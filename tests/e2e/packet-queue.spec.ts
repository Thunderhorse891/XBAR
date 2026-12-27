import { expect, test } from '@playwright/test';

test('a seller can set deadlines from packets and open the next missing record on this horse', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => window.localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  for (const [label, value] of [
    ['XBAR LLC', 'Example LLC'],
    ['Primary Ranch', 'Mesa Ranch'],
    ['Ranch manager', 'Test Manager'],
    ['ops@yourranch.com', 'qa@example.test'],
    ['Legal owner', 'Mesa Ranch'],
    ['Owner entity', 'Mesa Ranch'],
    ['Barn A', 'North'],
    ['Pasture 1', 'East'],
  ])
    await page.getByPlaceholder(label).fill(value);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Horse' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill('Copper Canyon');
  await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page.locator('.xs-objhead__name')).toHaveText(/copper canyon/i);
  const horseId = new URL(page.url()).pathname.split('/').at(-1);
  await page.goto('/app/sale-packets');
  const row = page.locator('.packet-horse').filter({ hasText: /copper canyon/i });
  await expect(row.getByRole('button', { name: 'Build packet' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('packet-queue.png') });
  const set = row.getByRole('button', { name: 'Set sale rules' });
  await expect(set).toBeVisible();
  await set.click();
  await row.getByLabel('Sale date').fill('2027-08-06');
  await row.getByLabel('Pickup date').fill('2027-08-12');
  await row.getByRole('combobox', { name: 'Coggins', exact: true }).selectOption('sale');
  await row.getByLabel('Vet Record').selectOption('pickup');
  await row.getByLabel('Coggins collection window').selectOption('6');
  await page.screenshot({ path: info.outputPath('sale-rules.png'), fullPage: true });
  await row.getByRole('button', { name: 'Save sale rules' }).click();
  await expect(row.getByText('Sale rules saved on this device.')).toBeVisible();
  await page.reload();
  await expect(row.getByText('Coggins · Missing')).toBeVisible();
  await expect(row.getByText('Vet Record · Missing')).toBeVisible();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath('packet-queue-' + width + '.png') });
  }
  await row.getByRole('button', { name: /Required before sale.*Coggins/ }).click();
  await expect(page).toHaveURL(/\/documents\?/);
  const params = new URL(page.url()).searchParams;
  expect(params.get('horse')).toBe(horseId);
  expect(params.get('stage')).toBe('Upload');
  await page.goto('/app');
  await expect(page.locator('.cover-action')).toContainText('Upload Coggins');
  await expect(page.locator('.inbox-action')).toHaveCount(2);
  await expect(page.locator('.inbox-action').first()).toContainText('Before sale · Missing · Aug 6, 2027');
  await expect(page.locator('.inbox-action').last()).toContainText('At pickup · Missing · Aug 12, 2027');
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.cover-action')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: info.outputPath('seller-inbox-' + width + '.png') });
  }
  await page.locator('.cover-action').click();
  await expect(page).toHaveURL(/\/documents\?/);
  expect(new URL(page.url()).searchParams.get('horse')).toBe(horseId);
  await expect(page.getByRole('tab', { name: /Upload/ })).toHaveAttribute('aria-selected', 'true');
});
