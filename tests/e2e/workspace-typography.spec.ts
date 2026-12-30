import { expect, test, type Locator } from '@playwright/test';

async function checkType(scope: Locator, screen: string) {
  const title = scope.getByRole('heading').first();
  await expect(title).toBeVisible();
  const metrics = await title.evaluate(async (heading) => {
    await document.fonts.ready;
    const style = getComputedStyle(heading);
    return { size: parseFloat(style.fontSize), weight: style.fontWeight, width: document.documentElement.scrollWidth };
  });
  const mismatches = await scope
    .locator('h1, h2, h3, label, button, input, select, a')
    .evaluateAll((elements) =>
      elements
        .filter(
          (el) => el.getClientRects().length && !/^["']?Inter XBAR["']?(?:,|$)/.test(getComputedStyle(el).fontFamily),
        )
        .map((el) => [el.tagName, el.className, getComputedStyle(el).fontFamily]),
    );
  expect.soft(mismatches, screen).toEqual([]);
  expect.soft(metrics.width, screen).toBeLessThanOrEqual(390);
  expect.soft(metrics.weight, screen).toBe('700');
  return metrics.size;
}

test('workspace titles, actions and the horse drawer keep the opening typeface across themes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Redbud');
  await page.getByLabel('Ranch name').fill('Redbud Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Redbud Ranch' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() =>
    Array.from(document.fonts).some((font) => font.family.includes('Inter XBAR') && font.status === 'loaded'),
  );
  expect(loaded).toBe(true);

  const pageTitles: Record<string, string> = {
    Expenses: 'Spending',
    Billing: 'Review Billing',
    Reports: 'Know what the herd is worth',
    Home: 'Redbud Ranch',
  };
  const sizes: Record<string, number> = {};
  for (const mode of ['night', 'day']) {
    if (mode === 'day') {
      await page.getByRole('button', { name: 'Account menu' }).click();
      await page.getByRole('menuitem', { name: 'Light mode' }).click();
    }
    await checkType(main, mode + ' Home');
    await main.getByRole('button', { name: 'Add Horse', exact: true }).click();
    await checkType(page.getByRole('dialog', { name: 'Add Horse' }), mode + ' Add Horse');
    await page.keyboard.press('Escape');
    for (const section of [
      'Horses',
      'Documents',
      'Buyer Packet',
      'Expenses',
      'Reports',
      'Settings',
      'Care Tasks',
      'Billing',
      'Home',
    ]) {
      await page.getByRole('button', { name: 'Open navigation' }).click();
      const nav = page.getByRole('navigation', { name: 'All sections' });
      await nav.getByRole('link', { name: section, exact: true }).click();
      await expect(main.getByRole('heading').first()).toHaveText(pageTitles[section] ?? section);
      if (section !== 'Home') {
        const screen = mode + ' ' + section;
        sizes[screen] = await checkType(main, screen);
      }
    }
  }
  // The ranch identity has its own scale. Other page titles should agree within one CSS pixel.
  const values = Object.values(sizes);
  expect(Math.min(...values), JSON.stringify(sizes)).toBeGreaterThanOrEqual(28);
  expect(Math.max(...values) - Math.min(...values), JSON.stringify(sizes)).toBeLessThan(1);
});
