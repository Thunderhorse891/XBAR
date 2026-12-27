import { expect, test } from '@playwright/test';
import type { DocumentRecord } from '../../src/types/xbar.js';

const longName = 'Copper Canyon Western Star';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Cedar Ridge');
  await page.getByLabel('Ranch name').fill('Cedar Ridge Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/horses');
  await expect(page.getByRole('heading', { name: 'Horses', exact: true })).toBeVisible();
  await page.evaluate(async (name) => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    for (const [horse, sex] of [
      [name, 'Gelding'],
      ['River Song', 'Mare'],
    ]) {
      const result = store.getState().addHorse({
        name: horse,
        barnName: horse.split(' ')[0],
        sex,
        segment: 'Sale Prospect',
        status: 'Sale Prep',
        owner: 'Ranch',
        ownerEntity: 'Ranch LLC',
        barn: 'East',
        pasture: 'East',
      });
      if (!result.ok) throw Error(result.message);
    }
  }, longName);
});

test('the mobile roster keeps the chosen horse, filter, and real photograph distinct from the emblem', async ({
  page,
}) => {
  const cards = page.locator('.horse-card');
  await expect(cards).toHaveCount(2);
  const first = cards.first();
  const second = cards.last();
  await expect(first.locator('.xb-horse-emblem')).toBeVisible();
  await expect(first.locator('.horse-card__image')).toHaveCount(0);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect((await first.boundingBox())!.y).toBe((await second.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await second.locator('.horse-card__title button').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  }
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const horses = [...store.getState().horses];
    horses[1] = { ...horses[1], profileImage: '/brand/horse-study.webp' };
    store.setState({ horses });
  });
  await expect(second.locator('.horse-card__image')).toBeVisible();
  await expect(second.locator('.xb-horse-emblem')).toHaveCount(0);
  await expect(first.locator('.xb-horse-emblem')).toBeVisible();
  await page.getByRole('combobox', { name: 'Sort horses' }).selectOption('asc');
  await expect(first).toContainText(longName.toUpperCase());
  await page.getByRole('button', { name: 'Geldings', exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText(longName.toUpperCase());
  await page.reload();
  await expect(page.getByRole('button', { name: 'Geldings', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Mares', exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('RIVER SONG');
  await page.getByRole('button', { name: 'Quick review River Song' }).click();
  await page.getByRole('link', { name: 'Open horse record', exact: true }).click();
  await expect(page.locator('.horse-detail .xs-objhead__name')).toHaveText('RIVER SONG');
  await expect(page.locator('.horse-detail .xb-horse-emblem')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add horse photo', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Inspect photos' })).toHaveCount(0);
});

test('roster alerts open each approved Coggins in its own horse’s library', async ({ page }) => {
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const documents: DocumentRecord[] = store.getState().horses.map((horse: { id: string }, i: number) => ({
      id: 'coggins-' + i,
      horseId: horse.id,
      type: 'Coggins',
      title: 'Coggins ' + i,
      state: 'Ready',
      localFileKey: 'file-' + i,
      uploadedBy: 'Tester',
      uploadedAt: '2025-06-01',
      source: 'Manual Upload',
      confidence: 0,
      duplicateRisk: 'Low',
      entities: { examDate: new Date(Date.now() - (i ? 350 : 400) * 86_400_000).toISOString().slice(0, 10) },
      extractedTextPreview: '',
      summary: '',
    }));
    store.setState({ documents });
  });
  for (const [index, label] of [/Coggins · Expired/, /Coggins due/].entries()) {
    await page.getByRole('link', { name: label }).click();
    await expect(page.getByRole('tab', { name: /Library/ })).toHaveAttribute('aria-selected', 'true');
    const row = page.getByRole('row', { name: `Coggins ${index} library actions` });
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(row.getByRole('button', { name: 'Open file' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Coggins/ })).toHaveCount(1);
    await page.goBack();
  }
});
