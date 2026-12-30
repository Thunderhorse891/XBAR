import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByPlaceholder('XBAR LLC').fill('Workflow Test');
  await page.getByPlaceholder('Primary Ranch').fill('Workflow Ranch');
  await page.getByPlaceholder('Ranch manager').fill('Test Manager');
  await page.getByPlaceholder('ops@yourranch.com').fill('workflow@example.test');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
}

async function addHorse(page: Page, name = 'Young Test Horse', segment = 'Young Stock') {
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Horse' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill(name);
  await drawer.getByLabel('Segment').selectOption(segment);
  await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page).toHaveURL(/\/horses\//);
  return page.url();
}

test('equipment creation asks for details and opens the correct editable asset', async ({ page }) => {
  await setup(page);
  await page.goto('/equipment');
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ path);
    useXbarStore.getState().addRanchAsset({ name: 'Existing tractor', category: 'Equipment', location: 'East Barn' });
  });
  await page.getByRole('button', { name: 'Add Equipment', exact: true }).first().click();
  const drawer = page.getByRole('dialog', { name: 'Add Equipment' });
  await expect(drawer).toBeVisible();
  await drawer.getByPlaceholder('e.g. Stock trailer (24ft)').fill('Trailer 24');
  await drawer.getByLabel('Category').selectOption('Transport');
  await drawer.getByLabel('Location').fill('West Barn');
  await drawer.getByRole('button', { name: 'Add Equipment', exact: true }).click();
  await expect(page).toHaveURL(/\/assets\?asset=/);
  const assetId = new URL(page.url()).searchParams.get('asset')!;
  await expect(page.getByRole('combobox', { name: 'Asset', exact: true })).toHaveValue(assetId);
  await expect(page.getByRole('textbox', { name: 'Location', exact: true }).first()).toHaveValue('West Barn');
  await page.getByRole('textbox', { name: 'Next service', exact: true }).fill('2026-12-01');
  await page.getByRole('button', { name: 'Save asset changes' }).click();
  await expect(page.getByText('Asset updated', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Next service', exact: true })).toHaveValue('2026-12-01');
});

test('profile upload and packet actions keep the selected horse', async ({ page }) => {
  await setup(page);
  const profile = await addHorse(page);
  const id = new URL(profile).pathname.split('/').at(-1)!;
  const profilePage = page.locator('.horse-detail');
  await expect(profilePage.getByRole('heading', { name: 'YOUNG TEST HORSE' })).toBeVisible();
  await expect(profilePage.getByText('Missing', { exact: true }).first()).toBeVisible();
  await expect(profilePage).not.toContainText(/readiness score|out of 100|to reach \d+|verified by XBAR/i);
  await page.getByRole('button', { name: 'Upload Records', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`horse=${id}.*upload=1`));
  await expect(page.getByText('Documents for YOUNG TEST HORSE and unassigned uploads')).toBeVisible();
  await page.goto(profile);
  await page.getByRole('button', { name: 'Buyer Packet', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`sale-packets\\?horse=${id}`));
  await expect(page.getByRole('dialog', { name: 'Buyer Packet' }).getByRole('combobox', { name: 'Horse' })).toHaveValue(
    id,
  );
});

test('Open Group keeps Young Stock filter across reload and excludes other groups', async ({ page }, testInfo) => {
  await setup(page);
  await addHorse(page);
  await addHorse(page, 'Other Test Horse', 'Broodmare');
  await page.goto('/herd-groups');
  await page
    .locator('.xs-card')
    .filter({ has: page.getByRole('heading', { name: 'Young Stock', exact: true }) })
    .getByRole('button', { name: 'Open Group', exact: true })
    .click();
  await expect(page).toHaveURL(/segment=Young\+Stock/);
  const program = page.getByRole('combobox', { name: 'Filter by program', exact: true });
  await expect(program).toBeVisible();
  await expect(program).toHaveValue('Young Stock');
  await expect(page.locator('.horse-card')).toHaveCount(1);
  await page.reload();
  await expect(program).toHaveValue('Young Stock');
  await expect(page.locator('.horse-card')).toHaveCount(1);
  const card = page.locator('.horse-card');
  await expect(card).toContainText(/Young Test Horse/i);
  await expect(card).not.toContainText(/Other Test Horse/i);
  await expect(page.getByRole('button', { name: 'Document gaps (1)', exact: true })).toBeVisible();
  const compact = await page.evaluate(() => matchMedia('(max-width: 760px)').matches);
  const placeholder = card.locator(compact ? '.xb-horse-emblem' : '.horse-media-fallback__label');
  await expect(card.getByRole('img', { name: /Young Test Horse.*No photo/i })).toBeVisible();
  await expect(placeholder).toBeVisible();
  const caption = card.locator('.horse-card__media-bottom');
  await expect(caption).toBeVisible();
  const bounds = await placeholder.boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual((await caption.boundingBox())!.y);
  await expect(card.locator('.horse-card__fact strong')).toHaveCount(3);
  for (const label of await card.locator('.horse-card__fact strong').all()) {
    expect(
      await label.evaluate((el) => el.scrollHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))),
    ).toBe(true);
  }
  await page.screenshot({ path: testInfo.outputPath('ranch-young-stock-filter.png'), fullPage: true });
});

test('empty equipment opens on creation and the first item can be found and edited on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.goto('/app/assets');
  await expect(page.getByText('Fleet ready')).toHaveCount(0);
  await expect(page.getByText(/asset is unavailable/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save asset changes' })).toHaveCount(0);
  const create = page.getByRole('button', { name: 'Add asset', exact: true });
  await expect(create).toBeInViewport({ ratio: 1 });
  await page.getByLabel('Asset name').fill('Stock trailer');
  await create.click();
  await expect(page.getByRole('combobox', { name: 'Asset', exact: true })).not.toHaveValue('');
  const search = page.getByRole('searchbox', { name: 'Search equipment' });
  await search.fill('no match');
  await page.getByRole('button', { name: /Clear search/ }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Asset register' })).toContainText('Stock trailer');
  await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('In Service');
  await page.getByRole('textbox', { name: 'Location', exact: true }).first().fill('West Barn');
  await page.getByRole('textbox', { name: 'Assigned to', exact: true }).fill('Shop');
  await page.getByRole('textbox', { name: 'Next service', exact: true }).fill('2027-01-12');
  await page.getByRole('button', { name: 'Save asset changes' }).click();
  await expect(page.locator('.command-brief__evidence-item').filter({ hasText: 'Available' }).locator('dd')).toHaveText(
    '0',
  );
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
