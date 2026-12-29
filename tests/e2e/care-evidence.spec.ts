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
  // Fresh workspace lands on the ranch dashboard (no seeded records).
  await expect(page.getByRole('heading', { name: 'Thunder Horse Ranch' })).toBeVisible({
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

test('Home links to one scheduled visit and verifies the local change before confirming it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2026-10-03T02:00:00Z'));
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Creek');
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.goto('/app/medical?horse=' + id);
  await page.getByRole('combobox', { name: 'Event type', exact: true }).selectOption('Farrier');
  await page.getByRole('combobox', { name: 'Care status', exact: true }).selectOption('planned');
  await page.getByLabel('Event title', { exact: true }).fill('Front shoes');
  await page.getByLabel('Care note', { exact: true }).fill('Confirm fit at the barn');
  await page.getByRole('button', { name: 'Save care event', exact: true }).click();
  await expect(page.getByText('Medical event added', { exact: true })).toBeVisible();
  const home = page.getByRole('navigation').getByRole('link', { name: 'Home', exact: true });
  await home.first().click();
  const priority = page.locator('.ranch-priority').filter({ hasText: 'Farrier visit' });
  await expect(priority).toContainText('Today');
  await expect(page.getByRole('main').getByRole('button', { name: 'Upload Records' })).toBeInViewport();
  await priority.click();
  await expect(page.getByRole('heading', { name: 'Front shoes' })).toBeVisible();
  await page.getByRole('button', { name: /Confirm completed on Oct 2/ }).click();
  await expect(page.getByText('Completion saved on this device.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Recorded as completed.')).toBeVisible();
  await page.locator('.briefing-back').first().click();
  await expect(page.locator('.ranch-home')).toBeVisible();
  await expect(priority).toHaveCount(0);
  await page.goto('/app/medical?horse=' + id + '&event=missing');
  await expect(page.getByText('Record unavailable')).toBeVisible();
  await expect(page.getByRole('button', { name: /Confirm completed/ })).toHaveCount(0);
});

test('an unconfirmed local save stays visible after leaving the appointment', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Bay');
  const target = await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const horse = store.getState().horses[0];
    const created = store.getState().addMedicalEvent(horse.id, {
      title: 'Fitting',
      body: 'Appointment',
      date: '2023-02-10',
      type: 'Farrier',
      author: 'QA',
      completionState: 'planned',
    });
    if (!created.ok) throw Error(created.message);
    const storagePath = '/src/lib/workspaceStorage.ts';
    const { getWorkspacePersistReceipt } = await import(/* @vite-ignore */ storagePath);
    if (!(await getWorkspacePersistReceipt()?.completed)) throw Error('Fixture was not stored');
    return '/app/medical?horse=' + horse.id + '&event=' + created.id;
  });
  await page.goto(target);
  const confirm = page.getByRole('button', { name: /Confirm completed/ });
  await expect(confirm).toBeVisible();
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    store.persist.setOptions({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  });
  await confirm.click();
  await expect(page.getByText(/Device save not confirmed/)).toBeVisible();
  await page.locator('.briefing-back').first().click();
  await page.getByRole('link', { name: /Device save not confirmed/ }).click();
  await expect(page.getByText(/Device save not confirmed/)).toBeVisible();
});

test('a private breeding reminder can be reviewed without implying a medical outcome', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-03T02:00:00Z'));
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Summer');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Breeding Record' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Breeding Record' });
  await drawer.getByLabel('Title', { exact: true }).fill('Call the office');
  await drawer.getByLabel('Remind me on (optional)').fill('2026-10-05');
  await drawer.getByLabel('Notes', { exact: true }).fill('Confirm visit time');
  await drawer.getByRole('button', { name: 'Save Breeding Record' }).click();
  await expect(drawer).toBeHidden();
  await page.getByRole('navigation').getByRole('link', { name: 'Home', exact: true }).first().click();
  const reminder = page.locator('.ranch-priority').filter({ hasText: 'Breeding reminder' });
  await reminder.click();
  await expect(page.getByRole('heading', { name: 'Call the office' })).toBeVisible();
  await expect(page.getByText(/does not confirm a breeding outcome/)).toBeVisible();
  await page.getByRole('button', { name: 'Mark reminder reviewed' }).click();
  await expect(page.getByText('Review saved on this device.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Reminder reviewed.')).toBeVisible();
  await page.locator('.briefing-back').first().click();
  await expect(page.locator('.ranch-home')).toBeVisible();
  await expect(reminder).toHaveCount(0);
});
