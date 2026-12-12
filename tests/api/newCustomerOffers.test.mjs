import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getCheckoutPriceIdByTier,
  findTierByPriceId,
  findBillingPeriodByPriceId,
  buildSubscriptionProfile,
  sellablePrices,
} from '../../api/_lib/subscription-plans.js';
import { verifyCheckoutPrice } from '../../api/_lib/checkout-price.js';

process.env.STRIPE_PRICE_ID_PROFESSIONAL = 'price_old_pro';
process.env.STRIPE_PRICE_ID_PROFESSIONAL_ANNUAL = 'price_old_pro_annual';
process.env.STRIPE_PRICE_ID_RANCH_OPS = 'price_old_ranch';
process.env.STRIPE_PRICE_ID_ENTERPRISE = 'price_old_enterprise';
process.env.STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY = 'price_new_pro';
process.env.STRIPE_NEW_PRICE_ID_RANCH_OPS_MONTHLY = 'price_new_ranch';
process.env.STRIPE_LEGACY_PRICE_IDS = 'price_historical=Professional:monthly';
test('new checkout allowlist offers only two monthly prices, never Free/annual/Enterprise', () => {
  for (const [tier, id] of [
    ['Professional', 'price_new_pro'],
    ['Ranch Ops', 'price_new_ranch'],
  ])
    assert.equal(getCheckoutPriceIdByTier(tier, 'monthly'), id);
  for (const tier of ['Starter', 'Enterprise', 'Professional', 'Ranch Ops', 'unknown'])
    assert.equal(getCheckoutPriceIdByTier(tier, 'annual'), '');
  for (const tier of ['Starter', 'Enterprise', 'unknown']) assert.equal(getCheckoutPriceIdByTier(tier, 'monthly'), '');
  assert.deepEqual(sellablePrices(), {
    monthly: { Starter: false, Professional: true, 'Ranch Ops': true, Enterprise: false },
    annual: { Starter: false, Professional: false, 'Ranch Ops': false, Enterprise: false },
  });
});
test('missing new binding never falls back to an old live checkout price', () => {
  const old = process.env.STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY;
  delete process.env.STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY;
  try {
    assert.equal(getCheckoutPriceIdByTier('Professional', 'monthly'), '');
    assert.equal(findTierByPriceId('price_old_pro'), 'Professional');
  } finally {
    process.env.STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY = old;
  }
});
test('both old/new prices retain entitlement recognition when new checkout is paused', () => {
  process.env.MANAGED_BILLING_ENABLED = 'false';
  for (const [id, tier, period] of [
    ['price_new_pro', 'Professional', 'monthly'],
    ['price_new_ranch', 'Ranch Ops', 'monthly'],
    ['price_old_pro', 'Professional', 'monthly'],
    ['price_old_pro_annual', 'Professional', 'annual'],
    ['price_old_enterprise', 'Enterprise', 'monthly'],
    ['price_historical', 'Professional', 'monthly'],
  ]) {
    assert.equal(findTierByPriceId(id), tier);
    assert.equal(findBillingPeriodByPriceId(id), period);
  }
});
test('price bindings with conflicting meanings fail closed for checkout and entitlements', () => {
  const old = process.env.STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY;
  process.env.STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY = 'price_old_pro';
  try {
    assert.equal(getCheckoutPriceIdByTier('Professional', 'monthly'), '');
    assert.equal(findTierByPriceId('price_old_pro'), null);
  } finally {
    process.env.STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY = old;
  }
});
test('new-price profiles store exact decimal rates without repricing historical contracts or changing limits', () => {
  const profile = (id) => buildSubscriptionProfile({ tier: 'Professional', billingStatus: 'active', priceId: id });
  assert.equal(profile('price_new_pro').monthlyRate, 19.99);
  assert.equal(profile('price_old_pro').monthlyRate, 29);
  assert.equal(profile('price_old_pro_annual').annualRate, 290);
  assert.deepEqual(profile('price_new_pro').usage, profile('price_old_pro').usage);
  const actual = buildSubscriptionProfile({
    tier: 'Professional',
    billingStatus: 'active',
    priceId: 'price_historical',
    price: {
      id: 'price_historical',
      currency: 'usd',
      unit_amount: 4500,
      recurring: { interval: 'month', interval_count: 1 },
    },
  });
  assert.equal(actual.monthlyRate, 45);
});
test('integer cents verify exactly 1999/2999; old rates, wrong account/mode/cadence/product and Free refuse', async () => {
  for (const [tier, id, amount] of [
    ['Professional', 'price_new_pro', 1999],
    ['Ranch Ops', 'price_new_ranch', 2999],
  ]) {
    const price = {
      id,
      active: true,
      livemode: false,
      type: 'recurring',
      currency: 'usd',
      unit_amount: amount,
      billing_scheme: 'per_unit',
      recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
      product: { active: true },
    };
    const stripe = {
      prices: { retrieve: async () => price },
      accounts: { retrieve: async () => ({ id: 'acct_pinned' }) },
    };
    const opts = {
      tier,
      billingPeriod: 'monthly',
      priceId: id,
      expectedAccountId: 'acct_pinned',
      expectedLivemode: false,
    };
    assert.equal(await verifyCheckoutPrice(stripe, opts), true);
    price.unit_amount = amount + 1;
    assert.equal(await verifyCheckoutPrice(stripe, opts), false);
    price.unit_amount = amount;
    assert.equal(await verifyCheckoutPrice(stripe, { ...opts, billingPeriod: 'annual' }), false);
    assert.equal(await verifyCheckoutPrice(stripe, { ...opts, expectedAccountId: 'acct_other' }), false);
    assert.equal(await verifyCheckoutPrice(stripe, { ...opts, expectedLivemode: true }), false);
    price.product.active = false;
    assert.equal(await verifyCheckoutPrice(stripe, opts), false);
  }
  assert.equal(
    await verifyCheckoutPrice({}, { tier: 'Starter', billingPeriod: 'monthly', priceId: 'price_free' }),
    false,
  );
});
