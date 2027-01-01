// Customer links must survive a deploy. Only preview builds may default to
// their temporary hostname. Never send someone to the parked custom domain.
export const productionOrigin = 'https://xbar-horse-management-app.vercel.app';

export function webOrigin(value) {
  if (!value?.trim()) return '';
  try {
    const url = new URL(value);
    if (url.username || url.password || /^(www\.)?xbar\.app\.?$/i.test(url.hostname)) return '';
    if (url.protocol === 'https:') return url.origin;
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.origin;
  } catch {
    // Invalid optional overrides cannot produce a working customer link.
  }
  return '';
}

// Valid custom share destinations may include an /app base or a hash router.
// Keep that routing information while preventing a parked override on native
// devices (where falling back to the current origin would mean localhost).
export function publicClientBase(value) {
  if (!value?.trim()) return '';
  return webOrigin(value) ? value.trim() : productionOrigin;
}

export function customerOrigin(env = process.env) {
  return (
    webOrigin(env.PUBLIC_APP_URL) ||
    webOrigin(env.VITE_PUBLIC_APP_URL) ||
    (env.VERCEL_ENV !== 'production' && env.VERCEL_URL && webOrigin('https://' + env.VERCEL_URL)) ||
    productionOrigin
  );
}

export function marketingOrigin(env = process.env) {
  return webOrigin(env.PUBLIC_SITE_ORIGIN) || webOrigin(env.PUBLIC_APP_URL) || productionOrigin;
}
