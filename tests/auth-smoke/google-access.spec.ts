import { expect, test, type Page } from '@playwright/test';
import { blockWebfonts, RECOVERY_EMAIL } from './support.js';

blockWebfonts();
test.use({ serviceWorkers: 'block' });

const settings = '**/auth/v1/settings*';
const google = (page: Page) => page.getByRole('button', { name: 'Continue with Google', exact: true });

async function checkPasswordForm(page: Page, signup: boolean) {
  await page.getByLabel('Email or User ID').fill(RECOVERY_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('Fixture-Only-123');
  await expect(page.getByRole('button', { name: signup ? 'Create Account' : 'Sign In', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Apple|Facebook/i })).toHaveCount(0);
}

for (const scenario of [
  { width: 390, signup: false, plan: 'invalid', expectedPlan: '' },
  { width: 390, signup: true, plan: 'Professional', expectedPlan: 'Professional' },
  { width: 1440, signup: false, plan: 'Ranch Ops', expectedPlan: 'Ranch Ops' },
  { width: 1440, signup: true, plan: '', expectedPlan: '' },
]) {
  const { width, signup, plan, expectedPlan } = scenario;
  test(`Google ${signup ? 'signup' : 'sign-in'} starts with a clean callback at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const origin = new URL(baseURL!).origin;
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:417\d$/);
    // Stop at the real SDK's first navigation. No Google account, email, or external redirect.
    const authorizations: URL[] = [];
    let checkedSettings = false;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname !== '/auth/v1/authorize') return route.continue();
      authorizations.push(url);
      return route.fulfill({ contentType: 'text/plain', body: 'Local authorization request received' });
    });
    await page.route(settings, (route) => {
      checkedSettings = true;
      return route.fulfill({ json: { external: { google: true, email: true, apple: true, facebook: true } } });
    });

    const input = new URLSearchParams({ source: 'invitation', mode: signup ? 'signup' : 'signin' });
    if (plan) input.set('plan', plan);
    await page.goto('/app/login?' + input);
    await expect(google(page)).toBeVisible();
    expect(checkedSettings).toBe(true);
    await checkPasswordForm(page, signup);
    await google(page).click();
    await expect(page.getByText('Local authorization request received')).toBeVisible();
    expect(authorizations).toHaveLength(1);
    const query = authorizations[0].searchParams;
    expect(query.getAll('provider')).toEqual(['google']);
    expect(query.getAll('redirect_to')).toHaveLength(1);
    const callback = new URL(query.get('redirect_to')!);
    expect(callback.origin).toBe(origin);
    expect(callback.pathname).toBe('/app/login');
    expect(callback.hash).toBe('');
    const expected = new URLSearchParams();
    if (signup) expected.set('mode', 'signup');
    if (expectedPlan) expected.set('plan', expectedPlan);
    expect([...callback.searchParams].sort()).toEqual([...expected].sort());
  });
}

for (const condition of ['disabled', 'unreachable'] as const) {
  test(`Google ${condition} keeps password access available`, async ({ page }) => {
    const unavailable = condition === 'unreachable';
    await page.route(settings, (route) =>
      unavailable
        ? route.abort('failed')
        : route.fulfill({ json: { external: { google: false, email: true, facebook: true, apple: true } } }),
    );
    const settled = unavailable
      ? page.waitForEvent('requestfailed', (request) => new URL(request.url()).pathname === '/auth/v1/settings')
      : page.waitForResponse(settings);
    await page.goto('/app/login' + (unavailable ? '?mode=signup' : ''));
    await settled;
    await checkPasswordForm(page, unavailable);
    await expect(page.getByRole('button', { name: /Google/i })).toHaveCount(0);
  });
}
