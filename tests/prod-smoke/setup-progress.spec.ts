import { expect, test, type Page } from '@playwright/test';

async function createWorkspace(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem('xbar-command-center-entry', 'true');
  });
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Checklist Test Ranch');
  await page.getByLabel('Ranch name').fill('Checklist Test Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible();
}

async function openChecklist(page: Page) {
  await page.evaluate(() => {
    window.history.pushState({}, '', '/app/getting-started');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Getting started', exact: true })).toBeVisible();
}

for (const viewport of [
  { name: 'desktop', width: 1440, height: 1000 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`${viewport.name} distinguishes workspace basics from the workflow checklist`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await createWorkspace(page);
    await openChecklist(page);

    const basics = page.getByRole('button', { name: 'Workspace basics 2 of 4 complete', exact: true });
    if (viewport.name === 'desktop') await expect(basics).toBeVisible();
    else await expect(page.locator('.xs-setupbar')).toBeHidden();

    const checklist = page.locator('.xs-card').filter({ hasText: 'Workflow checklist' });
    await expect(checklist).toContainText('1 of 7 steps are complete.');
    await expect(page.getByText(/\d+% set up/)).toHaveCount(0);
    await expect(page.locator('.xs-checkitem')).toHaveCount(7);
    const billing = page.locator('.xs-checkitem').filter({ hasText: 'Review billing' });
    await expect(billing.getByLabel('Not done', { exact: true })).toBeVisible();

    // Opening billing does not buy a plan or falsely complete the paid-plan step.
    await billing.getByRole('button', { name: 'Open billing', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Review Billing', exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Getting started', exact: true })).toBeVisible();
    await expect(checklist).toContainText('1 of 7 steps are complete.');
    await expect(billing.getByLabel('Not done', { exact: true })).toBeVisible();
    await page.reload();
    await expect(checklist).toContainText('1 of 7 steps are complete.');
    if (viewport.name === 'desktop') await expect(basics).toBeVisible();

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await page.screenshot({ path: info.outputPath(`workspace-setup-progress-${viewport.name}.png`), fullPage: true });
  });
}

for (const width of [320, 390, 1280]) {
  test(`all four home actions are reachable without scrolling and open real controls at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await createWorkspace(page);
    const group = page.getByRole('group', { name: 'Quick actions' });
    const actions = group.getByRole('button');
    await expect(actions).toHaveCount(4);
    await expect(page.getByRole('heading', { name: 'Checklist Test Ranch' })).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(page.locator('.ranch-cover img')).toHaveJSProperty('complete', true);
    expect(await page.locator('.ranch-cover img').evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(
      0,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const action of await actions.all()) {
      await expect(action).toBeInViewport({ ratio: 1 });
      const area = await action.boundingBox();
      expect(area?.height).toBeGreaterThanOrEqual(44);
      expect(area?.width).toBeGreaterThanOrEqual(44);
      const nav = await page.locator('.xs-mobilebar').boundingBox();
      if (nav && area) expect(area.y + area.height).toBeLessThanOrEqual(nav.y);
    }
    const open = async (name: string) => {
      await group.getByRole('button', { name, exact: true }).click();
      await expect(group).toBeHidden();
    };
    const back = async () => {
      await page.goBack();
      await expect(group).toBeVisible();
    };
    await open('Upload documents');
    await expect(page.getByRole('tab', { name: /Upload/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByLabel('Files', { exact: true })).toBeAttached();
    await back();
    await open('Review records');
    await expect(page.getByRole('tab', { name: /Review/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Review queue is clear')).toBeVisible();
    await back();
    await open('Sale packets');
    await expect(page.getByRole('heading', { name: 'Sale Packets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add first horse' })).toBeVisible();
    await back();
    await open('Add your first horse');
    await expect(page.getByLabel('Registered name')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create horse record', exact: true })).toBeDisabled();
  });
}

test('phone packet checks keep every fix in bounds and open the selected horse', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createWorkspace(page);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Horse' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill('Copper Canyon');
  await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page.locator('.xs-objhead__name')).toHaveText(/copper canyon/i);
  const id = new URL(page.url()).pathname.split('/').pop();
  await page
    .getByRole('navigation', { name: 'Mobile navigation' })
    .getByRole('link', { name: 'Home', exact: true })
    .click();
  await page.getByRole('group', { name: 'Quick actions' }).getByRole('button', { name: 'Sale packets' }).click();
  const row = page.locator('.packet-horse').filter({ hasText: /copper canyon/i });
  const build = row.getByRole('button', { name: 'Build packet' });
  await expect(build).toBeInViewport({ ratio: 1 });
  await row.getByText('What needs fixing').click();
  const fixes = row.getByRole('list', { name: /Packet requirements/i });
  await expect(fixes).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const button of await fixes.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box && box.x + box.width).toBeLessThanOrEqual(width);
    }
  }
  await fixes.getByRole('button', { name: 'Review ownership requirements' }).click();
  await expect(page).toHaveURL(/\/ownership\?horse=/);
  expect(new URL(page.url()).searchParams.get('horse')).toBe(id);
});
