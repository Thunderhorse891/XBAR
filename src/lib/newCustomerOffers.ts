import catalog from '../../shared/new-customer-offers.json' with { type: 'json' };
import type { SubscriptionProfile, SubscriptionTier } from '../types/xbar.js';

// New sales only. Stored subscription rates, historical Stripe mappings and
// entitlement limits remain authoritative for an existing workspace.
export const newCustomerOffers = catalog as ReadonlyArray<{
  tier: SubscriptionTier;
  name: string;
  monthlyAmountCents: number;
  currency: string;
  interval: string;
  requiresCheckout: boolean;
}>;
export const paidOffers = newCustomerOffers.filter((offer) => offer.requiresCheckout);
export function newCustomerOffer(tier: SubscriptionTier) {
  return newCustomerOffers.find((offer) => offer.tier === tier);
}

// Navigation only: never starts a trial, checkout, downgrade or local grant.
export function freeEntryPath(workspaceReady: boolean) {
  return workspaceReady ? '/' : '/setup';
}

export function subscriptionDisplayName(profile: Pick<SubscriptionProfile, 'tier' | 'monthlyRate'>) {
  return profile.tier === 'Starter' && profile.monthlyRate === 0 ? 'Free' : profile.tier;
}
