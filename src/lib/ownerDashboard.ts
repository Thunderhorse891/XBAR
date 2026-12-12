import { buildApiUrl } from './backendApi';

export class OwnerRequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function ownerRequest<T>(action: string, token: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(buildApiUrl(`/api/account/${action}`), {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    credentials: 'omit',
    signal,
  });
  const message =
    response.status === 401
      ? 'Your session could not be verified. Sign in again.'
      : response.status === 403
        ? 'Owner access could not be verified. Sign in again.'
        : 'This section could not load. Refresh to try again or contact support.';
  // Authorization is established by HTTP status, never by a parseable body.
  // A proxy's HTML/empty denial must still clear every owner resource.
  if (!response.ok) throw new OwnerRequestError(response.status, message);
  const body = await response.json();
  if (body?.ok !== true) throw new OwnerRequestError(response.status, message);
  return body as T;
}

export type OwnerSubscription = {
  id: string;
  customerId: string;
  name: string | null;
  email: string | null;
  status: string;
  cancelAtPeriodEnd: boolean;
  cancelAt: number | null;
  trialEnd: number | null;
  collectionPaused: boolean;
  createdAt: number | null;
  morePrices: boolean;
  prices: {
    id: string | null;
    amount: number | null;
    currency: string | null;
    interval: string | null;
    intervalCount: number;
    quantity: number | null;
    periodEnd: number | null;
  }[];
  workspaces: {
    id: string;
    name: string | null;
    tier: string | null;
    billingState: string | null;
    syncedAt: string | null;
  }[];
  subscriptionUrl: string;
  customerUrl: string | null;
};

export type OwnerDashboardData = {
  ok: true;
  fetchedAt: string;
  mode: 'live' | 'test';
  subscriptions: OwnerSubscription[];
  nextCursor: string | null;
  billingUrl: string;
  paymentsUrl: string;
  readiness: OwnerReadinessData['readiness'];
};

export type OwnerReadinessData = {
  ok: true;
  fetchedAt: string;
  readiness: {
    ok: boolean;
    warnings?: string[];
    reasons?: string[];
    subsystems: { email: boolean; remindersCron: boolean };
    checks: {
      billingReady: boolean;
      billingConfigured?: boolean;
      checkoutVerified?: boolean;
      manualPlanConfirmationRequired?: boolean;
      annualBillingUnavailable?: boolean;
      emailDeliveryVerificationRequired?: boolean;
    };
  };
};

export type OwnerAccountsData = {
  ok: true;
  fetchedAt: string;
  page: number;
  nextPage: number | null;
  accounts: {
    id: string;
    email: string | null;
    emailConfirmed: boolean;
    createdAt: string | null;
    lastSignInAt: string | null;
    ownedWorkspaces: OwnerSubscription['workspaces'];
  }[];
};

export function priceLabel(price: OwnerSubscription['prices'][number]) {
  if (price.amount === null || !price.currency || !price.interval) return 'See price in Stripe';
  try {
    const formatter = new Intl.NumberFormat(undefined, { style: 'currency', currency: price.currency });
    const divisor = 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2);
    return `${formatter.format(price.amount / divisor)} / ${price.intervalCount > 1 ? `${price.intervalCount} ` : ''}${price.interval}${price.intervalCount > 1 ? 's' : ''}`;
  } catch {
    return 'See price in Stripe';
  }
}
