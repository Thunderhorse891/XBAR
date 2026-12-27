import { expect, test } from '@playwright/test';
import type { HorseRecord } from '../../src/types/xbar.js';

test('mobile roster keeps actions on the selected horse and prioritizes sale over pickup', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => window.localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  for (const [label, value] of [
    ['XBAR LLC', 'Synthetic Sale'],
    ['Primary Ranch', 'Example Ranch'],
    ['Ranch manager', 'Test Manager'],
    ['ops@yourranch.com', 'qa@example.test'],
  ])
    await page.getByPlaceholder(label).fill(value);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/app$/);
  await page.goto('/app/horses');
  await page.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await page.getByLabel('Registered name').fill('Blue Mesa Moon');
  await page.getByLabel('Barn name').fill('Blue');
  await page.getByLabel('Legal owner').fill('Example Ranch');
  await page.getByLabel('Owner entity').fill('Example Ranch');
  await page.getByRole('button', { name: 'Create horse record', exact: true }).click();
  await expect(page).toHaveURL(/\/horses\/[^/]+$/);
  const horsePath = new URL(page.url()).pathname;
  const id = horsePath.split('/').at(-1);
  await page.goto('/app/horses');
  const upload = page.getByRole('link', { name: /Upload records for BLUE MESA MOON/i });
  const uploadUrl = new URL((await upload.getAttribute('href'))!, page.url());
  expect(uploadUrl.pathname).toBe('/app/documents');
  expect(uploadUrl.searchParams.get('horse')).toBe(id);
  expect(uploadUrl.searchParams.get('upload')).toBe('1');

  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ path);
    const requirements = {
      saleDate: '2027-06-15',
      pickupDate: '2027-06-17',
      required: { Coggins: 'sale', Registration: 'pickup' },
      cogginsMonths: 6,
    };
    useXbarStore.setState({
      horses: useXbarStore.getState().horses.map((horse: HorseRecord) => ({
        ...horse,
        sale: { ...horse.sale, requirements },
      })),
    });
  });
  const gap = page.getByRole('link', { name: /Coggins · Missing for BLUE MESA MOON/i });
  await expect(gap).toContainText('Before sale');
  await page.screenshot({ path: testInfo.outputPath('roster-before-sale.png') });
  await gap.click();
  await expect(page.getByRole('region', { name: 'Sale paperwork' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(horsePath);
  await expect(page.getByRole('button', { name: 'Ready to Sell' })).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: testInfo.outputPath('roster-sale-rule.png') });
});
