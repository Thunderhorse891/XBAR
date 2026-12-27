import { test, expect } from '@playwright/test';

test('signed-in workspace uses ranch data, the approved mark and an accessible, persistent night mode', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Redbud');
  await page.getByLabel('Ranch name').fill('Redbud Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  const home = page.locator('.ranch-home');
  await expect(home.getByRole('heading', { name: 'Redbud Ranch' })).toBeVisible();
  await expect(page.locator('.xs-mobile-brand img')).toHaveAttribute('src', '/brand/xbar-day.jpg');
  await expect(page.locator('.xb-intro')).toHaveCount(0);
  await expect(home.getByRole('link', { name: /Records health/ })).toContainText('—');
  await home.getByRole('button', { name: 'Add Horse', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill('North Star');
  await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page).toHaveURL(/\/horses\//);
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.evaluate((id) => {
    const path = '/src/store/useXbarStore.ts';
    return import(/* @vite-ignore */ path).then(({ useXbarStore }) =>
      useXbarStore.setState({
        buyerRoomEvents: [
          { id: 'one', kind: 'packet-downloaded', horseId: id, actor: 'Jen Q.', at: new Date().toISOString() },
          { id: 'two', kind: 'packet-viewed', horseId: 'other', actor: 'Unknown Horse', at: new Date().toISOString() },
        ],
      }),
    );
  }, id);
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(home.getByText('Jen Q.')).toBeVisible();
  await expect(home.getByText('Unknown Horse')).toHaveCount(0);
  await expect(home.locator('.ranch-photo.horse-media-fallback')).toBeVisible();
  await expect(home.locator('.ranch-photo img')).toHaveCount(0);
  await expect(home.getByRole('link', { name: /Build packet/i })).toHaveAttribute(
    'href',
    '/app/sale-packets?horse=' + encodeURIComponent(id),
  );
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Dark mode' }).click();
  await expect(page.locator('.xs-mobile-brand img')).toHaveAttribute('src', '/brand/xbar-night.jpg');
  await page.reload();
  await expect(page.locator('.xs-shell.xb-night')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Replay XBAR logo' }).click();
  await expect(page.locator('.xb-intro')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.xb-intro')).toHaveCount(0);
});
