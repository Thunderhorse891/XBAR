/*
 * Whether the server will create checkout sessions, answered in one place.
 *
 * This was two conventions. `/api/health` accepted the ordinary truthy set —
 * 1, true, yes, on — while `api/stripe/checkout.js` required the literal
 * string `true`, so a deployment configured with `MANAGED_BILLING_ENABLED=1`
 * had a readiness probe reporting healthy, a client offering checkout, and a
 * server rejecting every request as paused. Green, and unable to sell.
 *
 * The strict reading wins because it is the one that ACTS: the endpoint
 * creating Stripe sessions is the authority on whether the server will, and
 * `.env.example` and the go-live checklist have always documented `true`.
 * Widening it instead would turn real billing on for any deployment that had
 * written 1 and been safely inert until now, which is not a change a parser
 * cleanup gets to make.
 */
export function serverManagedBillingEnabled(env = process.env) {
  return env.MANAGED_BILLING_ENABLED?.trim().toLowerCase() === 'true';
}

/*
 * What the CLIENT does with its own flag, modelled faithfully rather than
 * assumed to match. `src/lib/platformConfig.ts` uses a generic reader shared
 * with every other VITE_ flag, so it accepts the broad set — and a readiness
 * probe that pretended otherwise would report a client which does not exist.
 */
export function clientManagedBillingEnabled(env = process.env) {
  const normalized = env.VITE_MANAGED_BILLING_ENABLED?.trim().toLowerCase() ?? '';
  return ['1', 'true', 'yes', 'on'].includes(normalized);
}

// Public readiness and checkout must agree: production never offers test-mode
// managed billing. This checks configuration shape only, without Stripe I/O.
export function serverStripeModeReady(env = process.env) {
  const key = env.STRIPE_SECRET_KEY?.trim() || '';
  if (env.VERCEL_ENV === 'production') return /^(sk|rk)_live_[A-Za-z0-9_]+$/.test(key);
  if (env.VERCEL_ENV === 'preview') return /^(sk|rk)_test_[A-Za-z0-9_]+$/.test(key);
  return true;
}

// The optional account pin has one shape contract for public readiness and
// server-side verification. An unset pin preserves existing deployments.
export function stripeAccountIdReady(accountId) {
  const value = accountId?.trim() || '';
  return !value || /^acct_[A-Za-z0-9]+$/.test(value);
}

function isHostedCheckout(env) {
  return env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview';
}

// Match the trimmed signing secret used by stripe/webhook.js and the shape
// checked by health.js. Only a signed event can prove delivery end to end.
export function serverCheckoutWebhookReady(env = process.env) {
  return !isHostedCheckout(env) || /^whsec_[A-Za-z0-9+/=_-]+$/.test(env.STRIPE_WEBHOOK_SECRET?.trim() || '');
}

// Hosted selling must be pinned to the account verified for that environment.
export function serverCheckoutAccountPinReady(env = process.env) {
  const account = env.STRIPE_ACCOUNT_ID?.trim();
  return (!isHostedCheckout(env) || Boolean(account)) && stripeAccountIdReady(account);
}
