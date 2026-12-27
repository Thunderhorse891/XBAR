import { expect, test } from '@playwright/test';
import type { DocumentRecord } from '../../src/types/xbar.js';

test('active document filters reconcile and open the chosen review without exposing archived files', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Double Creek');
  await page.getByLabel('Ranch name').fill('Double Creek Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/documents');
  await expect(page.getByRole('tab', { name: 'Upload' })).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const result = store.getState().addHorse({
      name: 'Copper Canyon',
      barnName: 'Copper',
      sex: 'Mare',
      segment: 'Sale Prospect',
      status: 'Sale Prep',
      owner: 'Ranch',
      ownerEntity: 'Double Creek',
      barn: 'East',
      pasture: '',
    });
    if (!result.ok) throw Error(result.message);
    const documents: DocumentRecord[] = (['Ready', 'Needs Review', 'Matched', 'Archived', 'Queued'] as const).map(
      (state, i) => ({
        id: 'record-' + i,
        horseId: store.getState().horses[0].id,
        title: 'Original ' + i,
        fileName: 'original-' + i + '.pdf',
        state,
        localFileKey: 'file-' + i,
        type: 'Vet Record',
        uploadedBy: 'Test',
        uploadedAt: '2026-06-01',
        confidence: 0,
        duplicateRisk: 'Low',
        source: 'Manual Upload',
        entities: {},
        extractedTextPreview: '',
        summary: '',
      }),
    );
    store.setState({ documents });
  });
  const inbox = page.getByRole('region', { name: 'Records health' });
  await expect(inbox).toContainText('1 of 4 records up to date');
  await expect(inbox).toContainText('25%');
  await expect(inbox.getByRole('button', { name: 'To review' })).toHaveAttribute('aria-pressed', 'true');
  await expect(inbox.getByRole('button', { name: /Original/ })).toHaveCount(3);
  await inbox.getByRole('button', { name: 'Current' }).click();
  await expect(inbox.getByRole('button', { name: /Original/ })).toHaveCount(1);
  await expect(inbox).toContainText('Original 0');
  await inbox.getByRole('button', { name: 'All', exact: true }).click();
  await expect(inbox.getByRole('button', { name: /Original/ })).toHaveCount(4);
  await expect(inbox).not.toContainText('Original 3');
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await inbox.getByRole('button', { name: /Original 2/ }).press('Enter');
  await expect(page).toHaveURL(/document=record-2/);
  await expect(page.getByRole('heading', { name: 'original-2.pdf' })).toBeVisible();
  await page.getByRole('button', { name: 'More document views' }).click();
  await expect(page.getByRole('tablist', { name: 'Document views' }).getByRole('tab')).toHaveCount(6);
  await page.getByRole('tab', { name: /Library/ }).click();
  await page.getByRole('button', { name: 'Archived (1)' }).click();
  await expect(page.getByRole('row', { name: 'Original 3 library actions' })).toBeVisible();
});

test('the first upload finishes in the requested review workflow and preserves its receipt', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Double Creek');
  await page.getByLabel('Ranch name').fill('Double Creek Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/documents');
  await page.locator('#documents-intake input[type=file]').setInputFiles({
    name: 'initial-upload.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('CERTIFICATE OF REGISTRATION\nRegistered Name: River Song\nOwner: Double Creek'),
  });
  await page.getByRole('button', { name: 'Upload for Review', exact: true }).click();
  await expect(page.getByText('Added to review queue', { exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Review/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'initial-upload.txt' })).toBeVisible();
});
