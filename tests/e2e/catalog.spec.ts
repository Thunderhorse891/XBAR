import { expect, test } from '@playwright/test';
import type { DocumentRecord } from '../../src/types/xbar.js';

for (const width of [390, 430, 1440]) {
  test('Dashboard opens the exact horse and review record with keyboard at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : width === 430 ? 932 : 960 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
    await page.route(/^https:\/\/fonts\./, (route) => route.abort());
    await page.goto('/app/setup');
    await page.getByLabel('Business name').fill('Double Creek');
    await page.getByLabel('Ranch name').fill('Double Creek Ranch');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    const main = page.getByRole('main');
    const add = main.getByRole('button', { name: 'Add Horse', exact: true });
    const upload = main.getByRole('button', { name: 'Upload Records', exact: true });
    await expect(add).toBeInViewport();
    await expect(upload).toBeInViewport();
    await expect(main.getByText('No records uploaded yet.')).toBeVisible();
    await page.keyboard.press('Tab');
    await add.focus();
    await expect(add).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Tab');
    await expect(upload).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Add Horse' });
    await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill('Copper Canyon');
    await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
    await expect(page).toHaveURL(/\/horses\//);
    const horseId = new URL(page.url()).pathname.split('/').at(-1)!;
    await expect(main.getByRole('heading', { name: /Copper Canyon/i }).first()).toBeVisible();
    await main.getByRole('button', { name: 'Upload Records', exact: true }).click();
    await expect(page.getByLabel('Attach to horse')).toHaveValue(horseId);
    await page.evaluate(async (horseId) => {
      const path = '/src/store/useXbarStore.ts';
      const { useXbarStore } = await import(/* @vite-ignore */ path);
      const documents: DocumentRecord[] = ['First', 'Second'].map((title, i) => ({
        id: 'fixture-' + i,
        horseId,
        title,
        fileName: title + '.pdf',
        type: 'Vet Record',
        state: 'Needs Review',
        source: 'Manual Upload',
        uploadedAt: new Date().toISOString(),
        uploadedBy: 'Test',
        confidence: 0,
        duplicateRisk: 'Low',
        entities: {},
        extractedTextPreview: '',
        summary: '',
      }));
      useXbarStore.setState({ documents });
    }, horseId);
    await page.getByRole('link', { name: 'Home', exact: true }).click();
    if (width < 1024) await page.getByRole('button', { name: 'Open navigation' }).click();
    const sidebar = page.getByRole('navigation', { name: width < 1024 ? 'All sections' : 'Primary', exact: true });
    const documents = sidebar.getByRole('link', { name: 'Documents', exact: true });
    await expect(documents.locator('.xs-nav__badge')).toHaveText('2');
    await expect(documents.locator('.xs-nav__badge')).toHaveCSS('background-color', 'rgb(35, 52, 72)');
    if (width < 1024) await page.keyboard.press('Escape');
    const second = main.getByRole('link', { name: /Second/ });
    await expect(second).toBeInViewport();
    await second.press('Enter');
    await expect(page).toHaveURL(/document=fixture-1/);
    await expect(main.getByRole('heading', { name: 'Second.pdf', exact: true })).toBeVisible();
    await expect(page.getByLabel('Assign horse')).toHaveValue(horseId);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('A conflicting source requires a manual correction and opens the next file only on request', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Double Creek');
  await page.getByLabel('Ranch name').fill('Double Creek Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Add Horse', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill('Copper Canyon');
  await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page).toHaveURL(/\/horses\//);
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const copper = store.getState().horses[0];
    const river = { ...copper, id: 'river', name: 'River Song', barnName: 'River' };
    const documents: DocumentRecord[] = ['River Song', 'Copper Canyon'].map((horseName, i) => ({
      id: 'record-' + i,
      horseId: copper.id,
      title: horseName,
      fileName: 'scan-' + i + '.pdf',
      type: 'Vet Record',
      state: 'Needs Review',
      source: 'Manual Upload',
      uploadedAt: new Date().toISOString(),
      uploadedBy: 'Test',
      confidence: 0,
      duplicateRisk: 'Low',
      entities: { horseName },
      extractedTextPreview: 'Registered Name: ' + horseName,
      summary: '',
    }));
    store.setState({ horses: [copper, river], documents });
  });
  const home = page.getByRole('link', { name: 'Home', exact: true });
  await home.click();
  await main.getByRole('region', { name: 'Ranch priorities' }).getByRole('link').first().click();
  await expect(page).toHaveURL(/document=record-0/);
  await expect(main.getByText('Check the horse before approval')).toBeVisible();
  await expect(page.getByLabel('Assign horse').locator('option:checked')).toHaveText(/Copper Canyon/i);
  await main.getByRole('button', { name: /Select River Song/i }).click();
  await expect(page.getByLabel('Assign horse')).toHaveValue('river');
  await expect(main.getByText('Check the horse before approval')).toHaveCount(0);
  await main.getByRole('button', { name: 'Approve file', exact: true }).click();
  await expect(main.getByText(/scan-0.pdf approved/)).toBeVisible();
  await main.getByRole('button', { name: 'Next record' }).press('Enter');
  await expect(main.getByRole('heading', { name: 'scan-1.pdf' })).toBeVisible();
  await expect(main.locator('.cd-detail')).toBeFocused();
  await expect(page).toHaveURL(/document=record-1/);
  await home.click();
  await expect(main.getByRole('region', { name: 'Ranch priorities' })).toHaveCount(0);
  await expect(main.locator('.ranch-entry')).toHaveCount(1);
});
