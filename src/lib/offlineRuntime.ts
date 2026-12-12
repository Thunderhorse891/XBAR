export type OfflineRuntimeStatus = 'unsupported' | 'ready' | 'registered' | 'failed';

const SERVICE_WORKER_URL = '/xbar-service-worker.js?v=20260630-vercel-freshness';
let updatePending = false;
const updateListeners = new Set<() => void>();

export function getOfflineUpdatePending() {
  return updatePending;
}

export function subscribeOfflineUpdate(listener: () => void) {
  updateListeners.add(listener);
  return () => {
    updateListeners.delete(listener);
  };
}

function announceUpdate() {
  if (updatePending) return;
  updatePending = true;
  for (const listener of updateListeners) listener();
}

const AUTH_CALLBACK_FRAGMENT_PARAMS = [
  'access_token',
  'refresh_token',
  'provider_token',
  'error',
  'error_code',
  'error_description',
];

/*
 * And the shape a REJECTED callback has by the time this runs.
 *
 * The parameters above are what Supabase sends, which is not what is in the URL
 * when `registerOfflineRuntime()` is called: `main.tsx` rewrites `#error=...`
 * into a readable `authError` FIRST, at module scope, and registers the worker
 * afterwards. So the fragment this looked for had already been replaced --
 * `/app/login?authError=otp_expired` under the browser router,
 * `/app/#/login?authError=otp_expired` under the hash one -- and both read as
 * "not a callback". Measured on the four shapes: the two Supabase sends match,
 * the two that actually exist at registration did not.
 *
 * A rejected callback holds no credential to destroy, so the reason to keep the
 * reload away from it is a different one -- the failure reason is the only
 * record of what went wrong, and it is consumed and removed from the URL as
 * soon as the screen shows it. A worker takeover reload landing after that
 * returns an ordinary sign-in form with no explanation at all, and nothing is
 * left anywhere to reconstruct one from.
 */
function carriesAuthFailureReason(params: URLSearchParams): boolean {
  return params.has('authError');
}

export function urlCarriesAuthCallback(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href, 'http://localhost');
  } catch {
    // An unparseable URL is not evidence that a credential is present, and
    // refusing every refresh on it would be a worse answer than allowing one.
    return false;
  }
  const hash = url.hash.replace(/^#/, '');
  const fragment = new URLSearchParams(hash);
  if (AUTH_CALLBACK_FRAGMENT_PARAMS.some((name) => fragment.has(name))) return true;
  if (carriesAuthFailureReason(url.searchParams)) return true;
  /*
   * Under the hash router the fragment IS the route, so the rewritten reason
   * lives in a query string of its own INSIDE the hash (`#/login?authError=...`)
   * and the parse above sees one oddly named parameter rather than a query.
   */
  const hashQuery = hash.indexOf('?');
  if (hashQuery >= 0 && carriesAuthFailureReason(new URLSearchParams(hash.slice(hashQuery + 1)))) return true;
  return url.searchParams.has('code');
}

// Retain the test reset signature; elapsed time never proves auth or writes settled.
export function resetOfflineRuntime(_options?: { now?: () => number }) {
  updatePending = false;
}

export async function registerOfflineRuntime(): Promise<OfflineRuntimeStatus> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  try {
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      // A worker takeover cannot establish that drafts, writes, uploads or auth
      // are settled. Never force navigation: retain this document and its local
      // originals, and let the user finish before closing/reopening the app.
      announceUpdate();
    });
    const registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL, { updateViaCache: 'none' });
    if (registration.waiting && hadController) announceUpdate();
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed' && hadController) announceUpdate();
      });
    });
    await registration.update();
    if (registration.waiting && hadController) announceUpdate();
    return registration.active || registration.waiting || registration.installing ? 'registered' : 'ready';
  } catch {
    return 'failed';
  }
}

export function isBrowserOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}
