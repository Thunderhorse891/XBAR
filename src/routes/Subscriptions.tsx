import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { startManagedCheckout } from '@/lib/billingApi';
import { parseCheckoutReturn, stripCheckoutReturnParam, watchCheckoutConfirmation } from '@/lib/checkoutReturn';
import { refreshWorkspaceSubscriptionProfile } from '@/lib/cloudWorkspace';
import { formatCurrencyCents } from '@/lib/format';
import { freeEntryPath, newCustomerOffer, paidOffers } from '@/lib/newCustomerOffers';
import { isNativeApp } from '@/lib/nativePlatform';
import {
  clearPendingHostedPurchase,
  isPendingHostedPurchase,
  pendingHostedPurchaseKey,
  pendingHostedPurchaseNotice,
  readPendingHostedPurchase,
} from '@/lib/pendingHostedPurchase';
import { stripeConfig } from '@/lib/platformConfig';
import { productEvent, productEventNames } from '@/lib/productEvents';
import { revenuePlanMatrix } from '@/lib/revenuePlanMatrix';
import { trackRuntimeEvent } from '@/lib/runtimeEvents';
import {
  getBillingPortalAction,
  getCheckoutReadiness,
  isCurrentPaidPlan,
  isEntitledBillingState,
  hasActivePaidPlan,
  isSubscriptionRecoverable,
} from '@/lib/subscriptionDecision';
import { subscriptionPlans } from '@/lib/subscriptionPlans';
import { getTrialState, trialDaysRemaining, trialStatusCopy } from '@/lib/trialSubscription';
import { useCloudStore } from '@/store/useCloudStore';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useWorkspaceReady, useXbarStore } from '@/store/useXbarStore';
import type { SubscriptionTier } from '@/types/xbar';
import './checkoutExperience.css';

const tiers = paidOffers.map((offer) => offer.tier);

type CheckoutErrorContext = {
  tier: SubscriptionTier;
  billingPeriod: 'monthly' | 'annual';
  workspaceId: string;
  userId: string | undefined;
};

function planAnchor(tier: SubscriptionTier) {
  return tier.replace(/\s/g, '-').toLowerCase();
}

function formatLimit(value: number, noun: string) {
  return `${value.toLocaleString()} ${value === 1 && noun.endsWith('s') ? noun.slice(0, -1) : noun}`;
}

export default function Subscriptions() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requestedValue = params.get('plan');
  const requestedTier = tiers.find((tier) => tier === requestedValue);
  const subscription = useXbarStore((state) => state.subscription);
  const workspaceReady = useWorkspaceReady();
  const canManageBilling = useCurrentRoleCapability('manageBilling');
  const session = useCloudStore((state) => state.session);
  const workspaceId = useCloudStore((state) => state.workspaceId);
  const pushToast = useUiStore((state) => state.pushToast);
  const [checkoutTier, setCheckoutTier] = useState<SubscriptionTier | null>(null);
  const [checkoutError, setCheckoutError] = useState<(CheckoutErrorContext & { message: string }) | null>(null);
  const checkoutErrorAttempt = useRef<CheckoutErrorContext | null>(null);
  const clearCheckoutError = useCallback(() => {
    checkoutErrorAttempt.current = null;
    setCheckoutError(null);
  }, []);
  useEffect(() => {
    // Invalidate notices synchronously even when an identity/role round trip
    // is batched into one render. This does not cancel or change the request.
    const unsubscribeCloud = useCloudStore.subscribe((next, previous) => {
      if (next.workspaceId !== previous.workspaceId || next.session?.user.id !== previous.session?.user.id)
        clearCheckoutError();
    });
    const unsubscribeWorkspace = useXbarStore.subscribe((next, previous) => {
      if (
        next.currentRole !== previous.currentRole ||
        hasActivePaidPlan(next.subscription) !== hasActivePaidPlan(previous.subscription) ||
        isSubscriptionRecoverable(next.subscription) !== isSubscriptionRecoverable(previous.subscription)
      )
        clearCheckoutError();
    });
    return () => {
      checkoutErrorAttempt.current = null;
      unsubscribeCloud();
      unsubscribeWorkspace();
    };
  }, [clearCheckoutError]);
  // After a lapse, `tier` is the baseline the workspace fell back to, so
  // recommending from it offers Professional to someone who just lost
  // Enterprise. purchasedTier is what they had.
  //
  // It is selected directly rather than passed through recommendedTier, which
  // advances to the next plan up: feeding a lapsed Professional through it
  // returns Ranch Ops, and Ranch Ops returns Enterprise. Restoring what lapsed
  // is not an upgrade recommendation, so the recommender is the wrong function
  // for it — it only looked right for Enterprise, where the clamp hides the
  // advance.
  //
  // Only when the workspace is not currently entitled. An active or comped
  // workspace has purchasedTier === tier, and there the upgrade recommendation
  // is exactly what the screen should lead with.
  const lapsedTier = isEntitledBillingState(subscription.billingState) ? undefined : subscription.purchasedTier;
  const defaultDecisionTier = requestedTier ?? (lapsedTier && tiers.includes(lapsedTier) ? lapsedTier : 'Professional');
  const [selectedTier, setSelectedTier] = useState<SubscriptionTier>(defaultDecisionTier);
  const decisionTier = selectedTier;
  const decisionOffer = newCustomerOffer(decisionTier)!;
  const decisionProfile = revenuePlanMatrix[decisionTier];
  const hasManagedIdentity = Boolean(session?.access_token && workspaceId);
  const billingEnabled = stripeConfig.managedBillingEnabled;
  // Only new monthly offers are sold here. Existing contract cadence is displayed separately.
  const billingPeriod = 'monthly' as const;
  const selectedPaymentLink = false;
  /*
   * Read once per render and passed to every billing decision below.
   *
   * App Store Review Guideline 3.1.1: a digital subscription sold inside the
   * app has to go through In-App Purchase, so a store build offers no purchase
   * path at all. The refusals live in getCheckoutReadiness and
   * getBillingPortalAction rather than in this JSX, so all four call sites
   * answer the same question and no role or Stripe configuration can reopen a
   * way around it.
   */
  const nativeApp = isNativeApp();
  /*
   * "Is there a checkout on this screen at all", which in a store build there
   * is not.
   *
   * Disabling the button was not enough, and this is the line that fixes the
   * rest. This flag drives the whole payment panel: without the native term it
   * still read "Due at checkout", "then monthly", "Payment: handled at
   * checkout", and rendered a "Card details / Secure checkout" box with card
   * number, expiration and CVC rows. Apple forbids PRESENTING the paywall, not
   * only completing it, so a store build that displays a card form and calls
   * the price "due at checkout" is the rejection even though nothing can be
   * bought behind it.
   */
  const selectedCheckoutConfigured = !nativeApp && (billingEnabled || selectedPaymentLink);
  // A workspace whose Stripe subscription can still bill it. Buying here would
  // open a second one beside it, so every checkout path is blocked.
  //
  // Read from the profile rather than derived from billingState, which cannot
  // answer this: 'Inactive' covers a canceled subscription, which is gone, and
  // a paused or unpaid one, which Stripe resumes once payment is sorted out.
  // Testing that state for the past-due value missed both of the latter and
  // left their plan buttons enabled.
  //
  // Older profiles predate the field, and reading absent as "no live
  // subscription" was wrong: the previous mapper stored past_due, unpaid and
  // incomplete_expired all as 'Past Due' and never produced 'Inactive', so
  // every legacy lapsed workspace sits in 'Past Due' with no flag — and two of
  // those three statuses can still be collected on. isSubscriptionRecoverable
  // falls back to the billing state for exactly that population.
  const subscriptionRecoverable = isSubscriptionRecoverable(subscription);
  // A paying workspace changing tiers is the other way to end up with two
  // subscriptions, and it is not recoverable, so the check above misses it
  // entirely. api/stripe/checkout.js refuses these server-side; this stops the
  // screen offering a button that would be refused.
  const subscriptionActive = hasActivePaidPlan(subscription);
  // A refusal must outlive its toast, but only for the purchase it describes.
  // Hide mismatched errors immediately, then discard them so switching back
  // cannot resurrect one (including a response arriving after a selection change).
  const checkoutErrorIsCurrent = Boolean(
    checkoutError &&
    checkoutError.tier === decisionTier &&
    checkoutError.billingPeriod === billingPeriod &&
    checkoutError.workspaceId === workspaceId &&
    checkoutError.userId === session?.user.id &&
    canManageBilling &&
    !subscriptionActive &&
    !subscriptionRecoverable,
  );
  useEffect(() => {
    const pending = checkoutErrorAttempt.current;
    if (
      (pending &&
        (pending.tier !== decisionTier ||
          pending.billingPeriod !== billingPeriod ||
          pending.workspaceId !== workspaceId ||
          pending.userId !== session?.user.id)) ||
      (checkoutError && !checkoutErrorIsCurrent)
    )
      clearCheckoutError();
  }, [
    checkoutError,
    checkoutErrorIsCurrent,
    decisionTier,
    billingPeriod,
    workspaceId,
    session?.user.id,
    clearCheckoutError,
  ]);

  const trialState = getTrialState(subscription.trialStart);
  const trialDaysLeft = trialState === 'active' ? trialDaysRemaining(subscription.trialStart) : 0;
  const trialCopy = trialStatusCopy(trialState, trialDaysLeft);
  /*
   * Where a workspace that already has a subscription is sent instead.
   *
   * Refusing checkout is right and is not enough on its own: without this the
   * primary action rendered disabled, the plan cards did nothing, and the copy
   * pointed at a billing portal the app never linked to. See
   * `getBillingPortalAction` for why routing here cannot duplicate a
   * subscription the way checkout would.
   */
  const hasBillingPortal = Boolean(stripeConfig.billingPortalUrl.trim());
  /*
   * Read once per render and passed to every readiness call below.
   *
   * App Store Review Guideline 3.1.1: a digital subscription sold inside the
   * app has to go through In-App Purchase, so a store build offers no purchase
   * path at all. The refusal lives in getCheckoutReadiness rather than in the
   * JSX here, so all three call sites answer the same question and no role or
   * Stripe configuration can reopen a way around it.
   */
  const billingPortalAction = getBillingPortalAction({
    portalUrl: stripeConfig.billingPortalUrl,
    canManageBilling,
    subscriptionActive,
    subscriptionRecoverable,
    nativeApp,
  });
  const continueWithoutPayment = () => navigate(freeEntryPath(workspaceReady));
  const checkoutReadinessLabel = selectedCheckoutConfigured
    ? 'Secure checkout opens next.'
    : 'Billing is not configured yet, so plans cannot be purchased in the app.';
  const selectedReadiness = getCheckoutReadiness({
    billingEnabled,
    canManageBilling,
    hasManagedIdentity,
    hasPaymentLink: selectedPaymentLink,
    checkoutInProgress: checkoutTier !== null,
    subscriptionRecoverable,
    // The third call site. Without it the prominent CTA promised secure
    // checkout while every plan card below it was disabled and clicking the CTA
    // was refused — all three have to answer the same question.
    subscriptionActive,
    hasBillingPortal,
    nativeApp,
  });
  // Entitlement, not price. The stored rate is the price of the plan that was
  // bought and survives a cancellation, so using it as the "this is your
  // current plan" signal marked a lapsed tier as current and disabled the
  // checkout the customer needed to resubscribe.
  const selectedPaidCurrent = isCurrentPaidPlan(subscription, decisionTier);

  const emit = useCallback(
    (
      eventName: Parameters<typeof productEvent>[0],
      payload: Record<string, unknown>,
      severity: 'info' | 'warning' = 'info',
    ) => {
      void trackRuntimeEvent({ workspaceId, severity, ...productEvent(eventName, payload) });
    },
    [workspaceId],
  );

  useEffect(() => {
    setSelectedTier(defaultDecisionTier);
  }, [defaultDecisionTier]);

  /*
   * A hosted purchase this deployment cannot confirm.
   *
   * With managed billing off there is no webhook, so completing a payment link
   * changes nothing the app can see. The customer comes back from Stripe to a
   * page that still says Starter with the buttons still enabled, does the
   * obvious thing, and is charged twice. See `pendingHostedPurchase`.
   */
  const [pendingPurchase, setPendingPurchase] = useState(() => readPendingHostedPurchase(workspaceId));

  /*
   * Another tab may have started the purchase.
   *
   * This state is a cache, and it was read once. Two billing tabs open at the
   * same time both began with nothing pending, so after the first redirected
   * the second still showed an enabled button. The redirect itself re-reads
   * storage — that is the guard — and this keeps what the customer is LOOKING
   * at honest, so they are not invited to click something that will be refused.
   */
  useEffect(() => {
    const syncFromStorage = (event: StorageEvent) => {
      // A null key means the whole store was cleared, which is also our answer.
      if (event.key && event.key !== pendingHostedPurchaseKey(workspaceId)) return;
      setPendingPurchase(readPendingHostedPurchase(workspaceId));
    };
    window.addEventListener('storage', syncFromStorage);
    return () => window.removeEventListener('storage', syncFromStorage);
  }, [workspaceId]);
  const purchaseAwaitingActivation =
    isPendingHostedPurchase(pendingPurchase, new Date(), workspaceId) && !subscriptionActive;
  const forgetPendingPurchase = () => {
    clearPendingHostedPurchase(workspaceId);
    setPendingPurchase(null);
  };

  /*
   * A return from Stripe's hosted checkout.
   *
   * `api/stripe/checkout.js` sends the customer back to this page with
   * `?checkout=success` or `?checkout=cancelled`, and nothing read the
   * parameter: the page reloaded showing Starter with the plan buttons still
   * enabled, and the customer concluded the payment had failed. The success
   * case says so up front and then polls the subscription profile until the
   * webhook lands — the row the webhook writes is the only thing that can
   * prove the payment, so the "confirming" state is not cleared until that row
   * says the workspace pays. See `checkoutReturn` for the pure half.
   */
  const [checkoutReturnState, setCheckoutReturnState] = useState<
    'confirming' | 'confirmed' | 'stale' | 'cancelled' | null
  >(null);
  const checkoutReturnHandled = useRef(false);

  /*
   * Read the return once and clean the URL immediately, so a refresh or a
   * back-navigation cannot re-run the handling. `plan=` is kept: it only
   * preselects the tier card and is not part of the return.
   */
  useEffect(() => {
    if (checkoutReturnHandled.current) return;
    checkoutReturnHandled.current = true;
    const kind = parseCheckoutReturn(window.location.search);
    if (!kind) return;
    const cleaned = stripCheckoutReturnParam(window.location.search);
    // Update the router as well as the address bar. Direct replaceState leaves
    // useSearchParams stale, so selecting a plan resurrects the old outcome.
    void navigate({ search: cleaned, hash: window.location.hash }, { replace: true });
    if (kind === 'cancelled') {
      setCheckoutReturnState('cancelled');
      return;
    }
    // The workspace may still be loading after the full-page Stripe return.
    // Keep the verification state so polling starts when its identity arrives.
    setCheckoutReturnState('confirming');
  }, [navigate]);

  /*
   * Confirm the completed checkout against the cloud profile.
   *
   * The webhook writes the profile on `checkout.session.completed`; until then
   * the screen still shows the pre-payment plan. Each poll re-reads the row
   * and activates the paid plan the moment the row says the workspace pays —
   * which is also what flips the plan cards, because both read
   * `hasActivePaidPlan`. A poll that cannot read the row keeps going: unknown
   * is not failure, and the timeout says "still confirming", never that the
   * payment failed.
   */
  useEffect(() => {
    if (checkoutReturnState !== 'confirming') return;
    return watchCheckoutConfirmation({
      readProfile: async (signal) => {
        const refreshed = await refreshWorkspaceSubscriptionProfile(workspaceId, signal);
        return refreshed.ok ? refreshed.profile : null;
      },
      onConfirmed: (profile) => {
        // Recheck identity at the actual write, including the brief interval
        // between a workspace switch and React cleaning up this effect.
        if (useCloudStore.getState().workspaceId !== workspaceId) return;
        useXbarStore.setState({ subscription: profile });
        emit(productEventNames.checkoutConfirmed, { tier: profile.tier });
        pushToast({
          title: 'Your plan is active',
          message: `${profile.tier} is now active on this workspace.`,
          tone: 'success',
        });
        setCheckoutReturnState('confirmed');
      },
      onTimeout: () => {
        emit(productEventNames.checkoutConfirmationStale, {}, 'warning');
        setCheckoutReturnState('stale');
      },
    });
  }, [checkoutReturnState, workspaceId, emit, pushToast]);

  const openBillingPortal = () => {
    if (!billingPortalAction) return;
    emit(productEventNames.checkoutRedirected, { tier: subscription.tier, method: 'billing_portal' });
    window.location.assign(billingPortalAction.url);
  };

  const selectTier = (tier: SubscriptionTier) => {
    if (tier !== decisionTier) clearCheckoutError();
    setSelectedTier(tier);
    const nextParams = new URLSearchParams(params);
    nextParams.set('plan', tier);
    setParams(nextParams, { replace: true });
  };

  const beginCheckout = async (tier: SubscriptionTier) => {
    clearCheckoutError();
    selectTier(tier);
    const errorAttempt = { tier, billingPeriod, workspaceId, userId: session?.user.id };
    checkoutErrorAttempt.current = errorAttempt;
    setCheckoutTier(tier);
    emit(productEventNames.checkoutStarted, {
      tier,
      currentTier: subscription.tier,
      source: requestedTier ? 'selected_plan' : 'billing',
    });

    const readiness = getCheckoutReadiness({
      billingEnabled,
      canManageBilling,
      hasManagedIdentity,
      hasPaymentLink: false,
      checkoutInProgress: false,
      subscriptionRecoverable,
      subscriptionActive,
      hasBillingPortal,
      nativeApp,
    });
    if (!readiness.ready) {
      emit(productEventNames.checkoutFailed, { tier, reason: readiness.reason }, 'warning');
      pushToast({
        title:
          readiness.mode === 'external'
            ? 'Plans are managed outside the app'
            : readiness.mode === 'manual'
              ? 'Billing not configured yet'
              : readiness.mode === 'recover'
                ? 'Payment needs to be settled first'
                : 'Checkout needs attention',
        // The external refusal already says the workspace is unchanged, and
        // saying it twice reads like something went wrong. Nothing did: a store
        // build is not supposed to sell anything.
        message:
          readiness.mode === 'external'
            ? readiness.reason
            : `${readiness.reason} Your workspace and current plan were not changed.`,
        tone: 'warning',
      });
      setCheckoutTier(null);
      return;
    }

    const managed = await startManagedCheckout({
      tier,
      workspaceId,
      accessToken: session?.access_token ?? '',
      billingPeriod,
    });
    if (managed.ok) {
      emit(productEventNames.checkoutRedirected, { tier, method: 'managed' });
      window.location.assign(managed.url);
      return;
    }

    emit(productEventNames.checkoutFailed, { tier, reason: managed.message }, 'warning');
    if (checkoutErrorAttempt.current === errorAttempt) setCheckoutError({ ...errorAttempt, message: managed.message });
    pushToast({
      title: 'Checkout needs attention',
      message: managed.message,
      tone: 'error',
    });
    setCheckoutTier(null);
  };

  const renderPaidPlan = (tier: SubscriptionTier) => {
    const config = subscriptionPlans[tier];
    const offer = newCustomerOffer(tier)!;
    const profile = revenuePlanMatrix[tier];
    const highlighted = tier === decisionTier;
    const paidCurrent = isCurrentPaidPlan(subscription, tier);
    const busy = checkoutTier === tier;
    const readiness = getCheckoutReadiness({
      billingEnabled,
      canManageBilling,
      hasManagedIdentity,
      hasPaymentLink: false,
      checkoutInProgress: checkoutTier !== null,
      subscriptionRecoverable,
      subscriptionActive,
      hasBillingPortal,
      nativeApp,
    });
    const chooseTier = () => {
      selectTier(tier);
      if (paidCurrent) return;
      if (!readiness.ready) {
        // A subscription already exists, so this cannot open checkout — but it
        // can open the place where that subscription is actually changed.
        // Returning silently is what left every upgrade with nowhere to go.
        if (billingPortalAction) openBillingPortal();
        return;
      }
      void beginCheckout(tier);
    };

    return (
      <article
        id={planAnchor(tier)}
        className={`checkout-plan${highlighted ? ' checkout-plan--selected' : ''}${paidCurrent ? ' checkout-plan--active' : ''}`}
        key={tier}
      >
        <div>
          <span>{highlighted ? 'Selected tier' : 'Operational tier'}</span>
          <h3>{tier}</h3>
          <p>{profile.fit}</p>
        </div>
        <div className="checkout-plan__price">
          <strong>{formatCurrencyCents(offer.monthlyAmountCents / 100)}</strong>
          <small>/ month</small>
        </div>
        <ul>
          <li>{formatLimit(config.limits.horseLimit, 'horses')}</li>
          <li>{formatLimit(config.limits.salePacketLimit, 'sale packets')} every 30 days</li>
        </ul>
        {/* Seat, document and storage quotas are already included in this
            canonical feature copy; show each once in the comparison card.
            What the tier includes, not just how much of it. Rendered whatever
            the billing configuration is: being unable to buy a plan is no
            reason to stop showing what it contains. */}
        <ul className="checkout-plan__features">
          {config.featureFlags.map((feature) => (
            <li key={feature}>{feature.replace('Everything in Starter', 'Everything in Free')}</li>
          ))}
        </ul>
        {paidCurrent ? (
          <button type="button" disabled={checkoutTier !== null} title="View current plan details" onClick={chooseTier}>
            View current plan
          </button>
        ) : (
          <button
            type="button"
            disabled={checkoutTier !== null}
            title={readiness.ready ? readiness.reason : `View ${tier} details. ${readiness.reason}`}
            onClick={chooseTier}
          >
            {busy
              ? 'Opening checkout...'
              : !readiness.ready
                ? `View ${tier}`
                : readiness.mode === 'recover'
                  ? 'Payment needs attention'
                  : `Choose ${tier}`}
          </button>
        )}
        <small>
          {paidCurrent ? 'New monthly offer. Your existing price is shown above and is unchanged.' : readiness.reason}
        </small>
      </article>
    );
  };

  return (
    <section className="checkout-route checkout-route--embedded">
      <div className="checkout-grid">
        <section className="checkout-panel checkout-panel--plans" aria-labelledby="checkout-title">
          <div className="checkout-heading">
            <p>Billing</p>
            <h1 id="checkout-title">Review Billing</h1>
            <span>
              Choose the tier that fits your workflow. Paid access changes only after server confirmation. Continuing
              with Free does not start a trial or change an existing subscription.
            </span>
          </div>

          {checkoutReturnState === 'confirming' && (
            <div className="checkout-return-banner" role="status">
              <span>Checking your plan</span>
              <strong>Confirming your payment…</strong>
              <p>Your plan activates here as soon as the payment is confirmed — usually within a few seconds.</p>
            </div>
          )}
          {checkoutReturnState === 'confirmed' && (
            <div className="checkout-return-banner" role="status">
              <span>Plan confirmed</span>
              <strong>Your plan is active.</strong>
              <button type="button" className="checkout-inline-action" onClick={() => setCheckoutReturnState(null)}>
                Dismiss
              </button>
            </div>
          )}
          {checkoutReturnState === 'stale' && (
            <div className="checkout-return-banner" role="status">
              <span>Confirmation pending</span>
              <strong>We&apos;re still confirming your payment.</strong>
              <p>
                We haven&apos;t verified an active plan yet. Check again in a moment. If you received a Stripe receipt,
                keep it and avoid starting another payment while activation is pending.
              </p>
              <button
                type="button"
                className="checkout-inline-action"
                onClick={() => setCheckoutReturnState('confirming')}
              >
                Check again
              </button>
              <button type="button" className="checkout-inline-action" onClick={() => setCheckoutReturnState(null)}>
                Dismiss
              </button>
            </div>
          )}
          {checkoutReturnState === 'cancelled' && (
            <div className="checkout-return-banner checkout-return-banner--quiet" role="status">
              <p>Checkout cancelled.</p>
              <button type="button" className="checkout-inline-action" onClick={() => setCheckoutReturnState(null)}>
                Dismiss
              </button>
            </div>
          )}

          <article className="checkout-trial" aria-label="Free plan">
            <div>
              <span>Free</span>
              <h2>$0 / month</h2>
              <p>
                Keep horse records, photos, paperwork and care notes together. No card required. No automatic paid
                conversion.
              </p>
              {trialState !== 'none' && (
                <p>
                  {trialCopy.heading} {trialCopy.message}
                </p>
              )}
            </div>
            <button type="button" onClick={continueWithoutPayment}>
              {subscriptionActive || subscriptionRecoverable || trialState !== 'none'
                ? 'Continue to workspace'
                : 'Continue with Free'}
            </button>
            <small>
              {subscriptionActive || subscriptionRecoverable
                ? 'Your existing subscription is unchanged.'
                : 'No checkout or trial starts when you continue.'}
            </small>
          </article>

          {(subscriptionActive || subscriptionRecoverable) && (
            <div className="checkout-return-banner" role="status" aria-label="Existing subscription">
              <strong>Existing subscription: {subscription.purchasedTier ?? subscription.tier}</strong>
              <p>
                {subscription.billingPeriod === 'annual'
                  ? subscription.annualRate === undefined
                    ? 'Existing annual rate unavailable.'
                    : `${formatCurrencyCents(subscription.annualRate)} / year`
                  : subscription.billingPeriod === 'monthly'
                    ? `${formatCurrencyCents(subscription.monthlyRate)} / month`
                    : 'Existing billing cadence unavailable.'}{' '}
                Your existing price and access are unchanged. Manage cancellation or payment details through your
                existing billing controls.
              </p>
            </div>
          )}

          <div className="checkout-plan-list" aria-label="Paid plans">
            {tiers.map(renderPaidPlan)}
          </div>
        </section>

        <aside className="checkout-panel checkout-panel--payment" aria-label="Payment method">
          <div className="checkout-heading checkout-heading--compact">
            <p>Billing summary</p>
            <h2>{decisionTier}</h2>
            <span>{decisionProfile.fit}</span>
          </div>

          <div className="checkout-total">
            <span>{selectedCheckoutConfigured ? 'Due at checkout' : 'Monthly price'}</span>
            <strong>{formatCurrencyCents(decisionOffer.monthlyAmountCents / 100)}</strong>
            <small>{selectedCheckoutConfigured ? 'then monthly' : 'not charged in app'}</small>
          </div>

          {selectedReadiness.mode === 'manual' ? (
            <div className="checkout-card-box" aria-label="Billing details">
              <div className="checkout-card-box__top">
                <span>Billing</span>
                <strong>Billing not configured yet</strong>
              </div>
              <p>
                Payment is not set up for this deployment, so no plan can be purchased here and no payment details are
                collected. Every tier below is still shown in full so you can compare what they include. Your workspace
                and current plan are unchanged.
              </p>
            </div>
          ) : selectedReadiness.mode === 'external' ? (
            <div className="checkout-card-box" aria-label="Billing details">
              <div className="checkout-card-box__top">
                <span>Billing</span>
                <strong>Managed outside the app</strong>
              </div>
              {/*
                Deliberately says nothing about where a plan CAN be bought.
                Guideline 3.1.1 forbids calls to action that direct customers to
                a purchasing mechanism other than In-App Purchase, and that
                covers plain instructions as much as links -- "sign in on the
                web to subscribe" is exactly such a direction, which is what an
                earlier version of this sentence said. Current plan state only.
              */}
              <p>
                Subscriptions are not sold in the app. Every tier is shown in full so you can compare what they include,
                and your workspace and current plan are unchanged.
              </p>
            </div>
          ) : (
            <div className="checkout-card-box" aria-label="Secure payment details">
              <div className="checkout-card-box__top">
                <span>Card details</span>
                <strong>Secure checkout</strong>
              </div>
              <label>
                <span>Card number</span>
                <div>Entered on the next secure step</div>
              </label>
              <div className="checkout-card-box__row">
                <label>
                  <span>Expiration</span>
                  <div>Next step</div>
                </label>
                <label>
                  <span>CVC</span>
                  <div>Next step</div>
                </label>
              </div>
              <p>Your card details are handled by the payment processor. XBAR never stores raw card numbers.</p>
            </div>
          )}

          <div className="checkout-status-list" aria-label="Billing details">
            {selectedCheckoutConfigured ? (
              <>
                <div>
                  <span>Billing</span>
                  <strong>Monthly</strong>
                </div>
                <div>
                  <span>Payment</span>
                  <strong>Handled at checkout</strong>
                </div>
                <div>
                  <span>Receipt</span>
                  <strong>After checkout</strong>
                </div>
              </>
            ) : (
              <>
                <div>
                  <span>Checkout</span>
                  <strong>Not configured</strong>
                </div>
                <div>
                  <span>Activation</span>
                  <strong>Not available in app</strong>
                </div>
                <div>
                  <span>Workspace</span>
                  <strong>No plan change</strong>
                </div>
              </>
            )}
          </div>

          {checkoutErrorIsCurrent && checkoutError && (
            <div className="checkout-return-banner checkout-return-banner--quiet" role="alert" aria-atomic="true">
              <strong>Checkout needs attention</strong>
              <p>{checkoutError.message}</p>
            </div>
          )}

          {billingPortalAction ? (
            <button
              className="checkout-primary-action"
              type="button"
              title={selectedReadiness.reason}
              onClick={openBillingPortal}
            >
              {billingPortalAction.label}
            </button>
          ) : (
            <button
              className="checkout-primary-action"
              type="button"
              disabled={!selectedReadiness.ready || selectedPaidCurrent}
              title={selectedPaidCurrent ? 'This plan is already active.' : selectedReadiness.reason}
              onClick={() => void beginCheckout(decisionTier)}
            >
              {checkoutTier === decisionTier
                ? 'Opening checkout...'
                : selectedPaidCurrent
                  ? 'Current plan'
                  : selectedReadiness.mode === 'external'
                    ? 'Managed outside the app'
                    : selectedReadiness.mode === 'manual'
                      ? 'Billing not configured yet'
                      : 'Continue to secure checkout'}
            </button>
          )}
          <button className="checkout-secondary-action" type="button" onClick={continueWithoutPayment}>
            {subscriptionActive || subscriptionRecoverable || trialState !== 'none'
              ? 'Continue to workspace'
              : 'Continue with Free — no card required'}
          </button>
          {/*
            Said plainly, because the alternative is a customer staring at a
            page that still says Starter and concluding the payment failed. The
            way out is offered in the same breath: nothing here can tell an
            abandoned checkout from an unconfirmed one, so the person who knows
            gets to say.
          */}
          {purchaseAwaitingActivation && pendingPurchase ? (
            <p className="checkout-note">
              {pendingHostedPurchaseNotice(pendingPurchase)}{' '}
              <button type="button" className="checkout-inline-action" onClick={forgetPendingPurchase}>
                I did not complete that purchase
              </button>
            </p>
          ) : (
            <p className="checkout-note">
              {selectedPaidCurrent
                ? 'This paid plan is already active.'
                : selectedReadiness.reason || checkoutReadinessLabel}
            </p>
          )}
        </aside>
      </div>
    </section>
  );
}
