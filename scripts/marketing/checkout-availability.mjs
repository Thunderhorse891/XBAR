// Server-side build only. A matching catalog is enough to point people to
// account billing, never to promise payment, entitlement or webhook delivery.
import Stripe from 'stripe';
import { verifyCheckoutPrice } from '../../api/_lib/checkout-price.js';
import {
  clientManagedBillingEnabled,
  serverCheckoutAccountPinReady,
  serverCheckoutWebhookReady,
  serverManagedBillingEnabled,
  serverStripeModeReady,
} from '../../api/_lib/managed-billing.js';
import { getCheckoutPriceIdByTier, PUBLIC_PAID_SUBSCRIPTION_TIERS } from '../../api/_lib/subscription-plans.js';

const createClient = (key) => new Stripe(key, { timeout: 4000, maxNetworkRetries: 0 });

export async function hasVerifiedCatalog(env, connect = createClient) {
  if (
    env.VERCEL_ENV !== 'production' ||
    !clientManagedBillingEnabled(env) ||
    !serverManagedBillingEnabled(env) ||
    !serverStripeModeReady(env) ||
    !serverCheckoutAccountPinReady(env) ||
    !serverCheckoutWebhookReady(env) ||
    !env.VITE_SUPABASE_URL?.trim() ||
    !env.VITE_SUPABASE_ANON_KEY?.trim() ||
    !env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  )
    return false;
  const clientUrl = env.VITE_SUPABASE_URL.trim().replace(/\/+$/, '');
  const serverUrl = (env.SUPABASE_URL || clientUrl).trim().replace(/\/+$/, '');
  if (!clientUrl.startsWith('https://') || clientUrl !== serverUrl) return false;

  const prices = PUBLIC_PAID_SUBSCRIPTION_TIERS.map((tier) => ({
    tier,
    priceId: getCheckoutPriceIdByTier(tier, 'monthly', env),
    billingPeriod: 'monthly',
    expectedLivemode: true,
  }));
  if (!prices.length || prices.some(({ priceId }) => !priceId)) return false;

  try {
    const stripe = connect(env.STRIPE_SECRET_KEY.trim());
    const account = await stripe.accounts.retrieve();
    if (account.id !== env.STRIPE_ACCOUNT_ID.trim() || account.charges_enabled !== true) return false;
    const results = await Promise.all(prices.map((price) => verifyCheckoutPrice(stripe, price)));
    return results.every(Boolean);
  } catch {
    // Do not log provider errors or embed connection settings in generated HTML.
    return false;
  }
}
