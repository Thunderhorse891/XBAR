import { PDFDocument } from 'pdf-lib';
import { expect, test, type Page } from '@playwright/test';

async function bootstrapWorkspace(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem('xbar-command-center-entry', 'true'));

  // The application router lives under /app (marketing owns the site root).
  await page.goto('/app/setup');

  const setupHeading = page.getByRole('heading', { name: 'Configure Workspace' });
  const setupVisible = await setupHeading.isVisible({ timeout: 5_000 }).catch(() => false);
  if (!setupVisible) {
    await page.goto('/app/setup');
  }
  await expect(setupHeading).toBeVisible({ timeout: 10_000 });

  // Fill by placeholder — stable against label theming.
  await page.getByPlaceholder('XBAR LLC').fill('XBAR Holdings');
  await page.getByPlaceholder('Primary Ranch').fill('Thunder Horse Ranch');
  await page.getByPlaceholder('Ranch manager').fill('Erin Wyrick');
  await page.getByPlaceholder('ops@yourranch.com').fill('ops@xbar.test');
  await page.getByPlaceholder('Legal owner').fill('Thunder Horse Ranch');
  await page.getByPlaceholder('Owner entity').fill('Thunder Horse Ranch LLC');
  await page.getByPlaceholder('Barn A').fill('Barn A');
  await page.getByPlaceholder('Pasture 1').fill('North Pasture');
  await page.getByRole('button', { name: 'Create workspace' }).click();

  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  // Fresh workspace lands on the plain-language getting-started dashboard (no seeded records).
  await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible({
    timeout: 15_000,
  });
}

// Seed one real horse through the global Create > Add Horse flow (persists to the store).
async function seedHorse(page: Page, name = 'Test Prospect') {
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Horse' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await expect(drawer).toBeVisible();
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill(name);
  await drawer.getByRole('button', { name: 'Add Horse' }).click();
  await expect(page).toHaveURL(/\/horses\//, { timeout: 15_000 });
}

test.use({ timezoneId: 'America/Los_Angeles' });
for (const careType of ['Deworming', 'Dental'] as const) {
  test(`completed ${careType} persists and changes care and sale-readiness together`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-03T02:00:00Z'));
    await bootstrapWorkspace(page);
    await seedHorse(page, 'Care Evidence Horse');
    const horseId = new URL(page.url()).pathname.split('/').at(-1)!;
    await page.goto(`/app/medical?horse=${horseId}&type=${careType}`);
    await expect(page.getByLabel('Event date', { exact: true })).toHaveValue('2026-10-02');
    await expect(page.getByRole('combobox', { name: 'Event type', exact: true })).toHaveValue(careType);
    await page.getByLabel('Event title', { exact: true }).fill(`${careType} completed`);
    await page.getByLabel('Care note', { exact: true }).fill('Care administered, synthetic acceptance test.');
    await page.getByRole('button', { name: 'Save care event', exact: true }).click();
    await expect(page.getByText('Medical event added', { exact: true })).toBeVisible();
    await page.reload();
    const result = await page.evaluate(
      async ({ horseId, careType }) => {
        const storePath = '/src/store/useXbarStore.ts';
        const carePath = '/src/lib/dashboardOps.ts';
        const scorePath = '/src/lib/saleReadinessScore.ts';
        const { useXbarStore } = await import(/* @vite-ignore */ storePath);
        const { buildCareBoardRows } = await import(/* @vite-ignore */ carePath);
        const { buildSaleReadinessScore } = await import(/* @vite-ignore */ scorePath);
        const horse = useXbarStore.getState().horses.find((horse: { id: string }) => horse.id === horseId);
        const key = careType === 'Dental' ? 'dental' : 'wormer';
        return {
          completion: horse.medicalTimeline[0].completionState,
          status: buildCareBoardRows([horse], [], [])[0].signals.find((signal: { key: string }) => signal.key === key)
            .status,
          earned: buildSaleReadinessScore({ horse, documents: [], receipts: [] }).components.find(
            (component: { key: string }) => component.key === 'care',
          ).earned,
        };
      },
      { horseId, careType },
    );
    expect(result).toEqual({ completion: 'completed', status: 'clear', earned: 7.5 });
  });
}

test('planned care remains due after the day passes and clears only after operator confirmation', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-03T02:00:00Z'));
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Planned Care Horse');
  const horseId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.goto(`/app/medical?horse=${horseId}&type=Deworming`);
  await page.getByLabel('Event date', { exact: true }).fill('2026-10-03');
  await page.getByLabel('Care note', { exact: true }).fill('Planned appointment, not administered.');
  await page.getByRole('button', { name: 'Save care event', exact: true }).click();
  await expect(page.getByText(/Future care cannot be completed/)).toBeVisible();
  await page.getByRole('combobox', { name: 'Care status', exact: true }).selectOption('planned');
  await page.getByRole('button', { name: 'Save care event', exact: true }).click();
  await expect(page.getByText('Medical event added', { exact: true })).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-10-05T02:00:00Z'));
  await page.reload();
  const status = () =>
    page.evaluate(async () => {
      const storePath = '/src/store/useXbarStore.ts';
      const carePath = '/src/lib/dashboardOps.ts';
      const { useXbarStore } = await import(/* @vite-ignore */ storePath);
      const { buildCareBoardRows } = await import(/* @vite-ignore */ carePath);
      return buildCareBoardRows(useXbarStore.getState().horses, [], [])[0].signals.find(
        (signal: { key: string }) => signal.key === 'wormer',
      ).status;
    });
  expect(await status()).toBe('due');
  await page.getByRole('button', { name: 'Confirm care completed', exact: true }).click();
  await expect(page.getByText('Care confirmed completed', { exact: true })).toBeVisible();
  await page.reload();
  expect(await status()).toBe('clear');
});

test('dedicated care form warns instead of confirming a refused device save', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Refused Care Horse');
  const horseId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.goto(`/app/medical?horse=${horseId}&type=Deworming`);
  await page.getByLabel('Event title', { exact: true }).fill('Refused deworming fixture');
  await page.getByLabel('Care note', { exact: true }).fill('Synthetic persistence refusal.');
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (this.name === 'xbar-workspace' && mode === 'readwrite') {
        throw new DOMException('Synthetic device write refusal', 'QuotaExceededError');
      }
      return transaction.call(this, stores, mode, options);
    };
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'xbar-live-workspace') throw new DOMException('Synthetic fallback refusal', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await page.getByRole('button', { name: 'Save care event', exact: true }).click();
  await expect(page.getByText('Device save not confirmed', { exact: true })).toBeVisible();
  await expect(page.getByText('Medical event added', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Keep XBAR open and check device storage/)).toBeVisible();
  await expect(page.getByLabel('Care note', { exact: true })).toHaveValue('');
  const count = () =>
    page.evaluate(async (id) => {
      const storePath = '/src/store/useXbarStore.ts';
      const { useXbarStore } = await import(/* @vite-ignore */ storePath);
      return useXbarStore
        .getState()
        .horses.find((horse: { id: string }) => horse.id === id)
        ?.medicalTimeline.filter((event: { title: string }) => event.title === 'Refused deworming fixture').length;
    }, horseId);
  expect(await count()).toBe(1);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save care event', exact: true })).toBeVisible();
  expect(await count()).toBe(0);
});

test('T3 — sale rules survive reload and use collection date from a reviewed PDF, separately from pickup', async ({
  page,
}, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-12-26T18:00:00Z'));
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Copper Canyon');
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.getByRole('region', { name: 'Sale paperwork' });
  const sale = page.getByRole('region', { name: 'Required before sale' });
  const pickup = page.getByRole('region', { name: 'Needed at pickup' });
  await panel.getByRole('button', { name: 'Set sale rules' }).click();
  await panel.getByLabel('Sale date').fill('2027-06-15');
  await panel.getByLabel('Pickup date').fill('2027-06-18');
  await panel.getByRole('combobox', { name: 'Coggins', exact: true }).selectOption('sale');
  await panel.getByLabel('Vet Record').selectOption('pickup');
  const save = panel.getByRole('button', { name: 'Save sale rules' });
  await expect(save).toBeDisabled();
  await panel.getByLabel('Coggins collection window').selectOption('6');
  await save.click();
  await expect(panel.getByText('Sale rules saved on this device.')).toBeVisible();
  await page.reload();
  await expect(sale).toContainText('2026-12-15');
  await expect(pickup).toContainText('Missing');
  await sale.getByRole('button', { name: 'Upload document' }).click();
  const file = await PDFDocument.create();
  file
    .addPage()
    .drawText(
      'COGGINS\nHorse Name: COPPER CANYON\nCollection Date: 2026-11-15\nTest Date: 2026-11-18\nIssue Date: 2026-12-20',
      { x: 48, y: 700, size: 16 },
    );
  await page.locator('#documents-intake input[type="file"]').setInputFiles({
    name: 'synthetic-coggins.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await file.save()),
  });
  await page.getByRole('button', { name: 'Add docs', exact: true }).click();
  await page.getByRole('tab', { name: /^3\. Review/ }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Document approved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to horse' }).click();
  await expect(sale).toContainText('Collected 2026-11-15');
  await expect(sale).toContainText('Too old');
  await expect(pickup).toContainText('Missing');
  await expect(pickup).not.toContainText('Coggins');
  await page.reload();
  await expect(sale).toContainText('Too old');
  await expect(pickup).toContainText('Missing');
  await expect.poll(() => panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel.locator('..').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: testInfo.outputPath('t3-mobile-six-month.png') });
  await panel.getByRole('button', { name: 'Edit sale rules' }).click();
  await panel.getByLabel('Coggins collection window').selectOption('12');
  await expect(sale).toContainText('Meets rule');
  await save.click();
  await expect(panel.getByText('Sale rules saved on this device.')).toBeVisible();
  await page.reload();
  await expect(sale).toContainText('Meets rule');
  await expect(sale).toContainText('2026-06-15');
  await expect(pickup).toContainText('Missing');
  await page.setViewportSize({ width: 1280, height: 900 });
  await panel.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: testInfo.outputPath('t3-desktop-twelve-month.png') });
});

test('phone seller can reopen one approved Coggins, check an unknown date and correct it without a second upload', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-26T18:00:00Z'));
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Copper Canyon');
  const profile = page.url();
  const horseId = new URL(profile).pathname.split('/').at(-1)!;
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.getByRole('region', { name: 'Sale paperwork' });
  const sale = page.getByRole('region', { name: 'Required before sale' });
  await panel.getByRole('button', { name: 'Set sale rules' }).click();
  await panel.getByLabel('Sale date').fill('2027-06-15');
  await panel.getByRole('combobox', { name: 'Coggins', exact: true }).selectOption('sale');
  await panel.getByLabel('Coggins collection window').selectOption('6');
  await panel.getByRole('button', { name: 'Save sale rules' }).click();
  await expect(panel.getByText('Sale rules saved on this device.')).toBeVisible();
  await page.goto('/app');
  await page.locator('.inbox-action').filter({ hasText: 'Upload Coggins' }).click();
  await expect(page.getByRole('button', { name: 'Back to home' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Return to sale packet' })).toHaveCount(0);
  await page.locator('#documents-intake input[type="file"]').setInputFiles({
    name: 'coggins-unknown.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'COGGINS\nHorse Name: COPPER CANYON\nDate blood drawn: unclear\nTest Date: 2026-12-18\nIssue Date: 2026-12-20',
    ),
  });
  await page.getByRole('button', { name: 'Add docs', exact: true }).click();
  await page.getByRole('tab', { name: /^3\. Review/ }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Document approved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to home' }).click();
  const task = page.locator('.inbox-action').filter({ hasText: 'Review Coggins' });
  await expect(task).toContainText('Unknown');
  await task.click();
  const correction = page.getByRole('region', { name: 'Review approved dates' });
  await expect(correction).toBeFocused();
  const link = new URL(page.url());
  expect(link.searchParams.get('horse')).toBe(horseId);
  expect(link.searchParams.get('record')).toBeTruthy();
  await correction.getByText('Check source and dates').click();
  const date = correction.getByLabel('Collection date');
  await expect(date).toHaveValue('');
  await date.fill('2026-12-14');
  await correction.getByRole('button', { name: 'Cancel' }).click();
  await expect(date).toHaveValue('');
  await page.goto(profile);
  await expect(sale).toContainText('Unknown');
  await sale.getByRole('button', { name: 'Check original' }).click();
  await expect(correction).toBeFocused();
  expect(new URL(page.url()).searchParams.get('record')).toBe(link.searchParams.get('record'));
  await correction.getByText('Check source and dates').click();
  await date.fill('2026-12-15');
  await correction.getByRole('button', { name: 'Approve dates' }).click();
  await expect(page.getByText('Dates approved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to horse' }).click();
  await expect(sale).toContainText('Meets rule');
  await page.reload();
  await expect(sale).toContainText('Collected 2026-12-15');
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible();
  await expect(task).toHaveCount(0);
});
