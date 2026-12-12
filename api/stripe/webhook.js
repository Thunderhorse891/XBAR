import Stripe from 'stripe';
import { readRawBody, sendJson } from '../_lib/http.js';
import { buildSubscriptionProfile, findTierByPriceId } from '../_lib/subscription-plans.js';
import {
  billingStateForStripeStatus,
  isEntitledBillingState,
  resolveWebhookTier,
} from '../_lib/subscription-status.js';
import { collectStripePages } from '../_lib/checkout-session.js';
import { getSupabaseAdmin } from '../_lib/supabase-admin.js';
import { subscriptionPeriodEnd } from '../_lib/stripe-objects.js';
import { handleInvoicePaymentFailed } from '../_lib/lifecycleTriggers.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

// Trimmed: a value pasted with a trailing newline puts the newline in the
// Authorization header (ERR_INVALID_CHAR, seen in production on 2026-09-28) or
// in the HMAC key, where it fails every signature. /api/health reads them the
// same way, so what it calls well-formed is what these use.
const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || '';
const stripe = stripeSecretKey ? new Stripe(stripeSecretKey, { apiVersion: '2026-02-25.clover' }) : null;

/*
 * The subscription that still entitles this CUSTOMER, if any other one does.
 *
 * The workspace billing row is per-workspace; Stripe subscriptions are per
 * customer, and a customer can have more than one. The checkout lock added in
 * this change exists precisely because the previous flow could create a second
 * Checkout Session for the same workspace — so duplicates are not hypothetical,
 * they are the state this branch was written without.
 *
 * With two subscriptions, cancelling either one used to deactivate the whole
 * workspace: the deleted payload was trusted as the final word, the row was
 * overwritten with `Inactive` and the canceled subscription's id, and the
 * sibling went on charging. The customer keeps paying and loses access, which
 * is the worst direction of the two.
 *
 * Only consulted when the event would DEACTIVATE. On the ordinary path — one
 * subscription, or an event that entitles — nothing here runs and no extra
 * Stripe call is made.
 *
 * PAGINATED, through the same `collectStripePages` the checkout flow uses. The
 * first version asked for one page of 100 and ignored `has_more`, which is the
 * identical mistake that helper's own comment records being fixed for open
 * Checkout Sessions — a single `list` call is the first page of the answer, not
 * the answer. A customer with a long subscription history would have had the
 * paying sibling sitting on page two and been deactivated anyway.
 *
 * An incomplete walk THROWS rather than reporting "no sibling". A partial list
 * cannot show that nothing else is paying, and the rule this flow already
 * follows is that unknown is not permission — there, not permission to charge;
 * here, not permission to cut off access.
 */
export async function findEntitlingSibling(stripe, customerId, canceledSubscriptionId) {
  const { items, complete } = await collectStripePages((params) =>
    stripe.subscriptions.list({ customer: customerId, status: 'all', ...params }),
  );

  if (!complete) {
    throw new Error(`Could not read every subscription for ${customerId}; refusing to deactivate on a partial list.`);
  }

  return (
    items.find(
      (candidate) =>
        candidate.id !== canceledSubscriptionId &&
        isEntitledBillingState(billingStateForStripeStatus(candidate.status)),
    ) ?? null
  );
}

async function syncWorkspaceSubscription({
  workspaceId,
  customerId,
  subscriptionId,
  priceId,
  price,
  status,
  currentPeriodEnd,
  quantity,
  eventId,
  eventType,
  eventCreatedAt,
  payload,
  entitlementFromSibling = false,
}) {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error('Supabase admin credentials are not configured.');
  }

  /*
   * The tier decision stays here: `resolveWebhookTier` needs the
   * STRIPE_PRICE_ID_* mapping, which lives in this deployment's environment
   * rather than in the database.
   *
   * Its `storedTier` read happens before the lock the RPC takes, which is
   * deliberate and not a second race. The stored tier is a fallback used ONLY
   * when the price id is unrecognized, and only for a non-entitling status — an
   * entitling status with an unknown price refuses outright. So that path never
   * grants access; it carries an existing tier label forward while the billing
   * state marks it inactive.
   */
  const { data: existingProfile, error: existingProfileError } = await supabase
    .from('workspace_subscription_profiles')
    .select('tier, payload')
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  // A failed read is not the same as "no row", and the difference is
  // destructive. resolveWebhookTier falls back to the baseline when there is no
  // stored tier, which is right for a workspace that has never subscribed — but
  // if this SELECT merely errored while the write below succeeds, a canceled
  // Professional or Enterprise subscription would be rewritten as Starter,
  // losing the purchased tier and its rate permanently rather than being marked
  // inactive. Throwing writes nothing and leaves the event for Stripe to retry.
  if (existingProfileError) {
    // The database's text is logged, not thrown: the thrown message becomes the
    // response body, which Stripe stores in its dashboard delivery log.
    console.error('[stripe webhook] subscription profile read failed', {
      workspaceId,
      message: existingProfileError.message,
    });
    throw new Error('Could not read the existing subscription profile.');
  }

  // The asymmetry between granting and withdrawing access lives in
  // resolveWebhookTier, next to the rest of the billing-status policy, so it is
  // testable without a Stripe signature or a database.
  const decision = resolveWebhookTier({
    status,
    mappedTier: findTierByPriceId(priceId),
    storedTier: existingProfile?.tier,
  });

  if (!decision.ok) {
    throw new Error(
      `Unrecognized Stripe price id "${priceId}" — no STRIPE_PRICE_ID_* env var matches it, so the tier is unknown and no entitlement was written.`,
    );
  }

  const tier = decision.tier;

  const existingUsage = existingProfile?.payload?.usage || {};
  const nextProfile = buildSubscriptionProfile({
    tier,
    billingStatus: status,
    // The period is a property of the price id: a Stripe Price pins its own
    // billing interval, so the line item's price id is what the purchase was
    // billed on — on the sibling path too, where priceId is the sibling's.
    priceId,
    price,
    renewalDate: currentPeriodEnd ? new Date(currentPeriodEnd * 1000).toISOString().slice(0, 10) : '',
    existingUsage,
  });

  /*
   * An unrecognized price on a NON-entitling event must not erase the period
   * the workspace was actually billed on. buildSubscriptionProfile reports
   * null for an unknown price id rather than guessing, so carry the stored
   * period forward instead of writing null over it. An entitling status with
   * an unknown price never reaches here: resolveWebhookTier refuses it above.
   */
  if (nextProfile.billingPeriod == null) {
    const storedPeriod = existingProfile?.payload?.billingPeriod;
    nextProfile.billingPeriod = storedPeriod === 'monthly' || storedPeriod === 'annual' ? storedPeriod : null;
  }

  // The same rule for the renewal date: an event that does not carry a period
  // end does not know the date, so it must not write a blank over a known one.
  if (!nextProfile.renewalDate) {
    const storedRenewal = existingProfile?.payload?.renewalDate;
    if (typeof storedRenewal === 'string' && storedRenewal) nextProfile.renewalDate = storedRenewal;
  }

  /*
   * One trial per workspace, ever: the trial record lives in the payload and
   * buildSubscriptionProfile does not know about it, so writing the fresh
   * profile over the stored one would erase it. A workspace that trialed,
   * bought, then canceled would then read as never-trialed and get a second
   * free trial. Carry the stored record forward, the same way the billing
   * period is carried above.
   *
   * This carry covers the sequential case, including databases that predate
   * the RPC-side merge. It is NOT sufficient on its own: it reads the trial
   * from a SELECT taken before xbar_apply_subscription_event takes its
   * advisory lock, so a trial that starts in that window would still be
   * erased by the full payload replace. The authoritative merge happens
   * inside the RPC, under the lock, against the current row
   * (supabase/migrations/20260924223000_preserve_trial_in_event_rpc.sql) —
   * this copy is the pre-migration fallback, not the guarantee.
   */
  const storedPayload = existingProfile?.payload;
  const storedTrial = storedPayload && typeof storedPayload === 'object' ? storedPayload.trial : undefined;
  if (storedTrial && typeof storedTrial === 'object') {
    nextProfile.trial = storedTrial;
  }

  /*
   * One call, because the ordering check and the three writes have to be
   * atomic.
   *
   * They were a SELECT for the newest applied event followed by three separate
   * upserts. That is a read-modify-write with no serialization, and Stripe
   * delivers concurrently: an older `updated` being retried and the `deleted`
   * that superseded it can both read the same previous timestamp, both decide
   * they are newest, and the older one write `Active` over the cancellation.
   * Both are then logged as processed, so no retry ever corrects it.
   *
   * `xbar_apply_subscription_event` takes an advisory lock on the workspace for
   * the length of its transaction, so the second caller sees the first one's
   * row and refuses. It returns false when it declined as stale — which is a
   * success for the delivery: the event has been superseded and Stripe should
   * stop retrying it.
   */
  const { data: applied, error: applyError } = await supabase.rpc('xbar_apply_subscription_event', {
    p_workspace_id: workspaceId,
    p_event_id: eventId,
    p_event_type: eventType,
    p_event_created_at: Number.isFinite(Number(eventCreatedAt)) ? new Date(Number(eventCreatedAt)).toISOString() : null,
    p_payload: payload,
    p_tier: tier,
    p_billing_state: nextProfile.billingState,
    p_monthly_rate: nextProfile.monthlyRate,
    // The period the subscription was bought on. Null when the price id is
    // unrecognized; the function preserves the stored column on null rather
    // than wiping it, and the payload above already carried the stored period
    // forward for the same case.
    p_billing_period: nextProfile.billingPeriod,
    p_profile: nextProfile,
    p_customer_id: customerId || '',
    p_subscription_id: subscriptionId || '',
    p_price_id: priceId || '',
    p_seat_count: Number(quantity || 1),
    /*
     * Whether this write's entitlement came from a SIBLING rather than from
     * the subscription this event is about.
     *
     * Only those writes carry a snapshot that can already be stale — the
     * sibling list is read before the advisory lock. An event about its own
     * subscription is not speculative, and the tie rule must not refuse one:
     * a re-subscription's `checkout.session.completed` can share a `created`
     * second with the cancellation it replaces, and refusing it would leave a
     * customer who has just paid with nothing.
     */
    p_from_sibling: entitlementFromSibling === true,
  });

  if (applyError) {
    throw new Error(`Subscription entitlement sync failed: ${applyError.message}`);
  }

  return { applied: applied === true };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: 'Method not allowed.' });
  }

  if (!stripe || !webhookSecret) {
    return sendJson(res, 503, { ok: false, message: 'Stripe webhook configuration is missing.' });
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch {
    return sendJson(res, 400, { ok: false, message: 'Invalid webhook request.' });
  }
  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, req.headers['stripe-signature'], webhookSecret);
  } catch {
    return sendJson(res, 400, { ok: false, message: 'Invalid webhook signature.' });
  }
  try {
    const payload = event.data.object;

    // Idempotency guard: Stripe retries deliveries, so a replayed event id is
    // acknowledged without re-running the sync (no duplicate Stripe API calls,
    // no racing upserts).
    const supabaseForReplay = getSupabaseAdmin();
    if (supabaseForReplay) {
      const { data: processedEvents } = await supabaseForReplay
        .from('workspace_subscription_events')
        .select('id')
        .eq('stripe_event_id', event.id)
        .limit(1);
      if (processedEvents?.length) {
        return sendJson(res, 200, { ok: true, duplicate: true });
      }
    }

    if (event.type === 'checkout.session.completed' && payload.mode === 'subscription') {
      const workspaceId = payload.metadata?.workspace_id;
      const subscriptionId = typeof payload.subscription === 'string' ? payload.subscription : payload.subscription?.id;
      const customerId = typeof payload.customer === 'string' ? payload.customer : payload.customer?.id;
      if (workspaceId && subscriptionId) {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        const lineItem = subscription.items.data[0];
        await syncWorkspaceSubscription({
          workspaceId,
          customerId,
          subscriptionId,
          priceId: lineItem?.price?.id || '',
          price: lineItem?.price,
          status: subscription.status,
          currentPeriodEnd: subscriptionPeriodEnd(subscription, lineItem),
          quantity: lineItem?.quantity || 1,
          eventId: event.id,
          eventType: event.type,
          eventCreatedAt: event.created * 1000,
          payload,
        });
      }
    }

    if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
      const workspaceId = payload.metadata?.workspace_id;
      const customerId = typeof payload.customer === 'string' ? payload.customer : payload.customer?.id;
      const lineItem = payload.items?.data?.[0];
      const directWorkspaceId = workspaceId || null;

      let resolvedWorkspaceId = directWorkspaceId;
      if (!resolvedWorkspaceId && customerId) {
        /*
         * A lookup that FAILED is not a customer with no workspace.
         *
         * Read as "no workspace", a timeout fell through to the 200 below: the
         * cancellation (or renewal) was acknowledged, nothing was written, and
         * Stripe never redelivered it. A non-2xx leaves it for Stripe's retry.
         *
         * `stripe_customer_id` is not unique, so more than one workspace is
         * possible after a manual repair. Picking one would move a paid plan to
         * whichever row came back first; the event is refused instead, and the
         * failed delivery in Stripe's log is the signal to fix the mapping
         * while Stripe is still retrying.
         *
         * Neither body carries the database's own error text: Stripe keeps the
         * response in its dashboard delivery log.
         */
        const supabase = getSupabaseAdmin();
        if (!supabase) {
          return sendJson(res, 503, { ok: false, message: 'Supabase admin credentials are not configured.' });
        }
        const { data: billingCustomers, error: billingCustomerError } = await supabase
          .from('workspace_billing_customers')
          .select('workspace_id')
          .eq('stripe_customer_id', customerId)
          .limit(2);
        if (billingCustomerError) {
          console.error('[stripe webhook] workspace lookup by customer failed', {
            eventId: event.id,
            customerId,
            message: billingCustomerError.message,
          });
          return sendJson(res, 503, { ok: false, message: 'Could not look up the workspace for this customer.' });
        }
        if ((billingCustomers?.length ?? 0) > 1) {
          console.error('[stripe webhook] customer is linked to more than one workspace', {
            eventId: event.id,
            customerId,
          });
          return sendJson(res, 409, {
            ok: false,
            message: 'This Stripe customer is linked to more than one workspace. Nothing was changed.',
          });
        }
        resolvedWorkspaceId = billingCustomers?.[0]?.workspace_id || null;
      }

      if (resolvedWorkspaceId) {
        /*
         * An `updated` event is not trusted for the STATUS. It is a trigger to
         * go and look.
         *
         * Timestamps cannot break a tie, and ties happen: a plan change and the
         * cancellation that follows it can share an `event.created` second, and
         * `event.created` has no sub-second component to separate them. If the
         * cancellation is delivered first and the superseded update arrives
         * afterwards, a strictly-older comparison lets the update through and
         * it restores `Active`. The advisory lock serializes the writes; it
         * cannot tell which of two identical timestamps came first, because
         * nothing in the data says.
         *
         * So the ordering guard stops what it can — anything strictly older —
         * and the authority for what the subscription IS comes from Stripe at
         * the moment of handling. A retried update then writes the current
         * truth rather than its own stale snapshot, whatever order it arrives
         * in.
         *
         * `deleted` keeps its payload. A deleted subscription cannot become
         * active again under the same id, so the event is already the final
         * word for it, and retrieving one that Stripe has finished purging
         * would fail and strand a cancellation unapplied — the one direction
         * that must never be lost.
         */
        let effective = payload;
        if (event.type === 'customer.subscription.updated' && payload.id) {
          effective = await stripe.subscriptions.retrieve(payload.id);
        }

        /*
         * A workspace is not deactivated while another subscription still pays
         * for it. See `findEntitlingSibling`.
         *
         * Deliberately NOT wrapped in a try: a list call that fails leaves the
         * question unanswered, and answering it wrongly deactivates a paying
         * customer. Throwing writes nothing and leaves the event for Stripe to
         * retry — the same choice the profile read above makes, for the same
         * reason.
         */
        let entitlementFromSibling = false;
        if (customerId && !isEntitledBillingState(billingStateForStripeStatus(effective.status))) {
          const sibling = await findEntitlingSibling(stripe, customerId, payload.id);
          if (sibling) {
            effective = sibling;
            // Recorded, not merely used: this is the one write whose
            // entitlement comes from a list read before the lock, so it is the
            // one the tie rule has to be able to tell apart from a real event.
            entitlementFromSibling = true;
          }
        }

        const effectiveLineItem = effective.items?.data?.[0] ?? lineItem;

        await syncWorkspaceSubscription({
          workspaceId: resolvedWorkspaceId,
          customerId,
          // The subscription the row DESCRIBES, which is the sibling when one
          // was adopted above — writing the canceled id there would point the
          // workspace's billing record at a subscription that no longer exists.
          subscriptionId: effective.id || payload.id,
          priceId: effectiveLineItem?.price?.id || '',
          price: effectiveLineItem?.price,
          status: effective.status,
          currentPeriodEnd: subscriptionPeriodEnd(effective, effectiveLineItem),
          quantity: effectiveLineItem?.quantity || 1,
          eventId: event.id,
          eventType: event.type,
          eventCreatedAt: event.created * 1000,
          payload,
          entitlementFromSibling,
        });
      }
    }

    /*
     * Dunning: a payment failed. One notice per INVOICE (Stripe fires this
     * event on every failed attempt, each with its own event id; the claim
     * inside handleInvoicePaymentFailed dedupes on the invoice id so the
     * customer is not emailed on every retry).
     *
     * A failed send returns a non-2xx so Stripe retries the delivery; the
     * billing replay guard above already dedupes by event id, and a dunning
     * claim is released only after a known non-send. Ambiguous attempts stay
     * pending for reconciliation, so webhook retries cannot duplicate mail.
     */
    if (event.type === 'invoice.payment_failed') {
      const supabaseForDunning = getSupabaseAdmin();
      if (!supabaseForDunning) {
        return sendJson(res, 503, { ok: false, message: 'Supabase admin credentials are not configured.' });
      }
      const dunning = await handleInvoicePaymentFailed({
        supabase: supabaseForDunning,
        stripe,
        invoice: payload,
        eventId: event.id,
        billingPortalUrl: process.env.VITE_STRIPE_BILLING_PORTAL_URL || process.env.STRIPE_BILLING_PORTAL_URL || '',
      });
      if (!dunning.ok && !dunning.skipped) {
        return sendJson(res, 503, { ok: false, message: 'Webhook processing failed. Please retry.' });
      }
    }

    return sendJson(res, 200, { ok: true });
  } catch {
    return sendJson(res, 503, { ok: false, message: 'Webhook processing failed. Please retry.' });
  }
}
