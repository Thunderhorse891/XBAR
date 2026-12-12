import offers from '../../shared/new-customer-offers.json' with { type: 'json' };

export const newCustomerOffers = Object.freeze(offers.map((offer) => Object.freeze({ ...offer })));
export const NEW_SALE_PRICE_ENV = Object.freeze({
  Professional: 'STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY',
  'Ranch Ops': 'STRIPE_NEW_PRICE_ID_RANCH_OPS_MONTHLY',
});
export function newCustomerPaidOffer(tier, billingPeriod = 'monthly') {
  if (billingPeriod !== 'monthly') return null;
  return newCustomerOffers.find((offer) => offer.tier === tier && offer.requiresCheckout === true) || null;
}
export function newCustomerPriceId(tier, billingPeriod = 'monthly', env = process.env) {
  if (!newCustomerPaidOffer(tier, billingPeriod)) return '';
  const id = env[NEW_SALE_PRICE_ENV[tier]]?.trim() || '';
  return /^price_[A-Za-z0-9_]+$/.test(id) ? id : '';
}
