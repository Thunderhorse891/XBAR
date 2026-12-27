/** Only offer supported web providers confirmed by the configured auth project. */
import { canPresentThirdPartySignIn } from './nativePlatform.js';

export const OAUTH_PROVIDERS = ['google', 'facebook', 'apple'] as const;

export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

// Same guarded access nativePlatform.ts uses: this module is compiled and
// imported by the node test suites, where import.meta.env does not exist.
const env = ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {}) as Record<
  string,
  string | undefined
>;

/**
 * Parse the configured provider list.
 *
 * Unknown names are dropped rather than passed through: `signInWithOAuth` would
 * reject them anyway, and a typo silently rendering a "Githbu" button is worse
 * than a typo rendering nothing.
 */
export function parseOAuthProviders(raw: string | undefined): OAuthProvider[] {
  if (!raw) return [];
  const requested = new Set(raw.split(',').map((entry) => entry.trim().toLowerCase()));
  // A single enforcement point, deliberately: a name reaches the UI only by
  // matching a declared provider, and it arrives in declaration order so the
  // button row does not reshuffle because someone reordered a variable.
  return OAUTH_PROVIDERS.filter((provider) => requested.has(provider));
}

export function configuredOAuthProviders(): OAuthProvider[] {
  return parseOAuthProviders(env.VITE_AUTH_OAUTH_PROVIDERS);
}

// Google is the only web provider being released. Native builds retain their email flow.
export function presentableOAuthProviders(configured: OAuthProvider[] = configuredOAuthProviders()): OAuthProvider[] {
  return canPresentThirdPartySignIn() && configured.includes('google') ? ['google'] : [];
}

// Check only the public provider flags. Never send the user's session, cookies
// or form contents, and never block the password form on this request.
export async function googleSignInAvailable(
  config: { url: string; anonKey: string },
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const response = await fetch(config.url.replace(/\/+$/, '') + '/auth/v1/settings', {
      headers: { apikey: config.anonKey },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    if (!response.ok) return false;
    const settings: { external?: { google?: unknown } } | null = await response.json();
    return settings?.external?.google === true;
  } catch {
    return false;
  }
}
