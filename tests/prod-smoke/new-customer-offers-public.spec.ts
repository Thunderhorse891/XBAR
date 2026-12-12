import { expect, test } from '@playwright/test';

for (const width of [390, 1440]) {
  test(`public pricing contains three monthly offers and no-card signup at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/pricing');
    await expect(page.getByRole('columnheader')).toHaveText(['Capacity', 'Free', 'Professional', 'Ranch Ops']);
    const prices = page
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: 'Monthly price', exact: true }) });
    await expect(prices.getByRole('cell')).toHaveText(['$0', '$19.99', '$29.99']);
    await expect(page.getByRole('link', { name: 'Start Free — no card required' })).toHaveAttribute(
      'href',
      '/app/login?mode=signup',
    );
    await expect(page.locator('body')).not.toContainText(/annual|\$49\.99|Choose Enterprise|Choose Starter/i);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`pricing-${width}.png`), fullPage: true });
  });
}
