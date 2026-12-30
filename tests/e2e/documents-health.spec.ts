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

test('global search selects the requested document and never substitutes a different original', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Synthetic Search');
  await page.getByLabel('Ranch name').fill('Search Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const documents: DocumentRecord[] = (['Needs Review', 'Archived', 'Ready'] as const).map((state, i) => ({
      id: 'record&' + i,
      title: 'Record ' + i,
      fileName: 'original-' + i + '.pdf',
      type: 'Vet Record',
      state,
      uploadedBy: 'Test',
      uploadedAt: '2026-06-01',
      confidence: 0,
      duplicateRisk: 'Low',
      source: 'Manual Upload',
      entities: {},
      extractedTextPreview: '',
      summary: '',
    }));
    store.setState({ documents });
  });
  const library = page.locator('.cd-library');
  for (const i of [2, 1, 0]) {
    await page.getByRole('button', { name: /Search horses, documents/ }).click();
    await page.getByPlaceholder('Search horses, documents, buyers, and modules').fill('Record ' + i);
    await page
      .locator('.command-palette__result')
      .filter({ hasText: 'Record ' + i })
      .click();
    const row = library.getByRole('row', { name: 'Record ' + i + ' library actions' });
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(row).toBeInViewport();
    await expect(library.locator('tbody tr')).toHaveCount(1);
    await expect(row).toContainText('original-' + i + '.pdf');
    if (i === 1) {
      await expect(row).toContainText('Archived');
      await expect(row.getByRole('button', { name: 'Review' })).toHaveCount(0);
    }
  }
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    store.setState({ documents: store.getState().documents.slice(1) });
  });
  await expect(library).toContainText('This document is unavailable');
  await expect(library.locator('tbody tr')).toHaveCount(0);
  await library.getByRole('button', { name: 'Browse library' }).click();
  await expect(library.getByRole('button', { name: 'Active (1)' })).toBeVisible();
  await expect(library.getByRole('row', { name: 'Record 2 library actions' })).toBeVisible();
});

test('ownership creation and proof links follow role changes without losing the original', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Synthetic Permissions');
  await page.getByLabel('Ranch name').fill('Ownership Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/ownership');
  await expect(page.locator('.ownership-ops')).toBeVisible();
  const original = 'CERTIFICATE OF REGISTRATION\nRegistered Name: BLUE MOON\nRegistration Number: 1234567';
  await page.evaluate(async (text) => {
    const path = '/src/store/useXbarStore.ts';
    const vault = '/src/lib/localFileVault.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const { storeLocalFile } = await import(/* @vite-ignore */ vault);
    const result = store.getState().addHorse({
      name: 'BLUE MOON',
      registrationNumber: '1234567',
      barnName: 'Blue',
      sex: 'Mare',
      segment: 'Sale Prospect',
      status: 'Sale Prep',
      owner: 'Ranch',
      ownerEntity: 'Synthetic',
      barn: 'East',
      pasture: '',
    });
    if (!result.ok) throw Error(result.message);
    const document: DocumentRecord = {
      id: 'source',
      horseId: result.id,
      title: 'Original certificate',
      fileName: 'original.txt',
      type: 'Registration',
      state: 'Ready',
      localFileKey: await storeLocalFile(new Blob([text]), 'original.txt', 'text/plain', 'local'),
      uploadedBy: 'Test',
      uploadedAt: '2026-06-01',
      confidence: 1,
      duplicateRisk: 'Low',
      source: 'Manual Upload',
      entities: { horseName: 'BLUE MOON', registrationNumber: '1234567' },
      extractedTextPreview: text,
      summary: '',
    };
    store.setState({ documents: [document], ownershipRecords: [], currentRole: 'Owner' });
  }, original);
  const role = (currentRole: 'Owner' | 'Admin') =>
    page.evaluate(async (next) => {
      const path = '/src/store/useXbarStore.ts';
      const { useXbarStore: store } = await import(/* @vite-ignore */ path);
      store.setState({ currentRole: next });
    }, currentRole);
  const row = page.locator('.ownership-row').filter({ hasText: 'BLUE MOON' });
  await expect(row).toBeDisabled();
  await expect(row).toContainText('Ask an admin');
  await page.goto('/app/documents?stage=Library&from=search&document=source');
  const library = page.locator('.cd-library');
  await expect(library.getByRole('button', { name: 'Open file' })).toBeEnabled();
  await role('Owner');
  await library.getByRole('button', { name: 'Ownership' }).click();
  await expect(page.getByText(/Only an admin can create ownership/)).toBeVisible();
  const create = page.getByRole('button', { name: 'Create ownership record' });
  const link = page.getByRole('button', { name: 'Link document' });
  await expect(create).toHaveCount(0);
  await role('Admin');
  await create.click();
  const selection = page.getByLabel('Use for ownership record');
  await selection.selectOption({ label: 'Registration certificate — missing' });
  await expect(link).toBeEnabled();
  await role('Owner');
  await expect(selection).toHaveCount(0);
  await expect(link).toHaveCount(0);
  await role('Admin');
  await selection.selectOption({ label: 'Registration certificate — missing' });
  await link.click();
  await role('Owner');
  await expect(page.getByText('Linked: Registration certificate')).toBeVisible();
  await expect(link).toHaveCount(0);
  const bytes = await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const vault = '/src/lib/localFileVault.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const { readLocalFile } = await import(/* @vite-ignore */ vault);
    const entry = await readLocalFile(store.getState().documents[0].localFileKey);
    return entry?.blob.text();
  });
  expect(bytes).toEqual(original);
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
