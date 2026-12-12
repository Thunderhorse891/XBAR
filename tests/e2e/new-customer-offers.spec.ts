import { expect, test, type Page } from '@playwright/test';

// Real app UI; isolated local identities and intercepted API responses only.
// These regressions do not prove signup, cloud persistence or Stripe checkout.
async function billing(page: Page) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:(?:4174|4189)(?:\/|$))/, (route) => route.abort());
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByPlaceholder('XBAR LLC').fill('Offer QA');
  await page.getByPlaceholder('Primary Ranch').fill('Synthetic Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.evaluate(async () => {
    const storePath = '/src/store/useXbarStore.ts';
    const cloudPath = '/src/store/useCloudStore.ts';
    const configPath = '/src/lib/platformConfig.ts';
    const { useXbarStore } = await import(storePath);
    const { useCloudStore } = await import(cloudPath);
    const { stripeConfig, apiConfig } = await import(configPath);
    stripeConfig.managedBillingEnabled = true;
    apiConfig.baseUrl = '';
    useCloudStore.setState({
      workspaceId: 'offer-fixture',
      session: { access_token: 'synthetic', user: { id: 'offer-fixture' } },
    });
    useXbarStore.setState({
      currentRole: 'Admin',
      subscription: {
        ...useXbarStore.getState().subscription,
        monthlyRate: 0,
        billingState: 'Inactive',
        trialStart: undefined,
      },
    });
    history.pushState({}, '', '/app/billing?plan=Enterprise&period=annual');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Review Billing' })).toBeVisible();
}

for (const width of [390, 1440]) {
  test(`three offers and payment-free continuation at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const writes: string[] = [];
    await page.route('**/api/stripe/**', async (route) => {
      writes.push(route.request().url());
      await route.fulfill({
        status: 503,
        json: { ok: false, message: 'Checkout unavailable. Please try again later.' },
      });
    });
    await billing(page);
    await expect(page.getByRole('article', { name: 'Free plan' })).toContainText('$0 / month');
    await expect(page.locator('.checkout-plan__price strong')).toHaveText(['$19.99', '$29.99']);
    await expect(page.getByRole('button', { name: /Annual|trial|Starter|Enterprise/i })).toHaveCount(0);
    await expect(page.locator('.checkout-route')).not.toContainText(/\$12\b|\$49\.99|\$79\b|\$199\b|\$20\b|\$30\b/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`billing-${width}.png`), fullPage: true });
    const before = await page.evaluate(async () => {
      const path = '/src/store/useXbarStore.ts';
      return JSON.stringify((await import(path)).useXbarStore.getState().subscription);
    });
    await page.getByRole('button', { name: 'Continue with Free', exact: true }).click();
    await expect(page).toHaveURL(/\/app$/);
    expect(writes).toEqual([]);
    const after = await page.evaluate(async () => {
      const path = '/src/store/useXbarStore.ts';
      return JSON.stringify((await import(path)).useXbarStore.getState().subscription);
    });
    expect(after).toBe(before);
  });

  test(`public pricing contains three monthly offers and no-card signup at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('http://127.0.0.1:4189/pricing');
    await expect(page.locator('.plan h2')).toHaveText(['Free', 'Professional', 'Ranch Ops']);
    await expect(page.locator('.plan__price')).toHaveText(['$0/month', '$19.99/month', '$29.99/month']);
    await expect(page.getByRole('link', { name: 'Start Free — no card required' })).toHaveAttribute(
      'href',
      '/app/login?mode=signup',
    );
    await expect(page.locator('body')).not.toContainText(/annual|\$49\.99|Choose Enterprise|Choose Starter/i);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`pricing-${width}.png`), fullPage: true });
  });
}

test('both new paid choices send tier and monthly cadence, never a price or amount', async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/stripe/checkout', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: 503, json: { ok: false, message: 'Checkout unavailable. Please try again later.' } });
  });
  await billing(page);
  await page.getByRole('button', { name: 'Choose Professional', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  await expect(page.locator('.checkout-primary-action')).toBeEnabled();
  await page.getByRole('button', { name: 'Choose Ranch Ops', exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(
    requests.map(({ returnUrl, ...body }) => {
      expect(new URL(String(returnUrl)).origin).toBe('http://127.0.0.1:4174');
      return body;
    }),
  ).toEqual([
    { tier: 'Professional', billingPeriod: 'monthly', workspaceId: 'offer-fixture' },
    { tier: 'Ranch Ops', billingPeriod: 'monthly', workspaceId: 'offer-fixture' },
  ]);
});

test('existing annual contract remains unchanged and cannot buy a duplicate subscription', async ({ page }) => {
  const writes: string[] = [];
  await page.route('**/api/stripe/**', (route) => {
    writes.push(route.request().url());
    return route.abort();
  });
  await billing(page);
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(path);
    useXbarStore.setState({
      subscription: {
        ...useXbarStore.getState().subscription,
        tier: 'Enterprise',
        purchasedTier: 'Enterprise',
        monthlyRate: 199,
        annualRate: 1990,
        billingPeriod: 'annual',
        billingState: 'Active',
      },
    });
  });
  await expect(page.getByRole('status', { name: 'Existing subscription' })).toContainText('$1,990.00 / year');
  await expect(page.locator('.checkout-primary-action')).toBeDisabled();
  await page.getByRole('button', { name: 'Continue to workspace', exact: true }).first().click();
  expect(writes).toEqual([]);
  const profile = await page.evaluate(async () => {
    const p = '/src/store/useXbarStore.ts';
    return (await import(p)).useXbarStore.getState().subscription;
  });
  expect(profile).toMatchObject({
    tier: 'Enterprise',
    monthlyRate: 199,
    annualRate: 1990,
    billingPeriod: 'annual',
    billingState: 'Active',
  });
});
