import { expect, test } from '@playwright/test';

test('synthetic worker takeover retains an actual unsaved setup form in the same page', async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:(?:4174|4191)(?:\/|$))/, (route) => route.abort());
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  const name = page.getByPlaceholder('XBAR LLC');
  await name.fill('Unsaved synthetic ranch');
  const before = page.url();
  await page.evaluate(async () => {
    const runtimePath = '/src/lib/offlineRuntime.ts';
    const runtime = await import(runtimePath);
    Object.defineProperty(navigator.serviceWorker, 'controller', { configurable: true, value: {} });
    await runtime.registerOfflineRuntime();
    (window as unknown as { updateMarker: string }).updateMarker = 'same-document';
    navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
    navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
  });
  await expect(page.getByRole('status').filter({ hasText: 'An XBAR update is ready.' })).toBeVisible();
  await expect(name).toHaveValue('Unsaved synthetic ranch');
  await expect(page).toHaveURL(before);
  expect(await page.evaluate(() => (window as unknown as { updateMarker: string }).updateMarker)).toBe('same-document');
  await expect(page.getByText('Then close all XBAR tabs and reopen XBAR to update.', { exact: false })).toBeVisible();
});
