import { expect, test, type Page } from '@playwright/test';

// Actual app routes with local synthetic identity/state; no hosted login or writes.
async function dashboard(page: Page) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:4174(?:\/|$))/, (route) => route.abort());
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByPlaceholder('XBAR LLC').fill('Synthetic dashboard');
  await page.getByPlaceholder('Primary Ranch').fill('Synthetic ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.evaluate(async () => {
    const storePath = '/src/store/useXbarStore.ts',
      cloudPath = '/src/store/useCloudStore.ts';
    const { useXbarStore } = await import(storePath);
    const { useCloudStore } = await import(cloudPath);
    // Model the normal settled Auth/workspace result, not just a bearer token.
    // No app route or write guard is replaced by this local fixture.
    localStorage.setItem('xbar-records-owner', 'dashboard-fixture');
    useCloudStore.setState({
      status: 'signed-in',
      initialized: true,
      authReady: true,
      workspaceReady: true,
      workspaceId: 'dashboard-fixture',
      workspaceRole: 'Admin',
      autosaveReady: true,
      autosaveUnlocked: true,
      session: {
        access_token: 'synthetic-local-only',
        user: { id: 'dashboard-fixture', email: 'dashboard@example.test' },
      },
    });
    useXbarStore.setState({ currentRole: 'Admin' });
  });
}
async function navigate(page: Page, to: string) {
  await page.evaluate((url) => {
    history.pushState({}, '', url);
    dispatchEvent(new PopStateEvent('popstate'));
  }, to);
}
for (const width of [390, 1280]) {
  test(`dashboard actions open working forms at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await dashboard(page);
    const actions = page.locator('.xs-hero__actions');
    const add = actions.getByRole('button', { name: 'Add horse', exact: true });
    const upload = actions.getByRole('button', { name: 'Upload documents', exact: true });
    await expect(add).toBeEnabled();
    await expect(upload).toBeEnabled();
    for (const button of [add, upload]) {
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    await expect(page.getByText('First steps', { exact: true })).toHaveCount(0);
    await add.focus();
    await expect(add).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/horses\?new=1$/);
    await expect(page.getByRole('heading', { name: 'Add a horse', exact: true })).toBeVisible();
    await expect(page.getByLabel('Registered name', { exact: true })).toBeVisible();
    await navigate(page, '/app');
    const uploadAgain = page
      .locator('.xs-hero__actions')
      .getByRole('button', { name: 'Upload documents', exact: true });
    await uploadAgain.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/documents\?upload=1$/);
    const files = page.getByLabel('Files', { exact: true });
    await expect(files).toBeEnabled();
    await files.setInputFiles({
      name: 'synthetic.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n% synthetic fixture\n%%EOF'),
    });
    await expect(page.getByText('1 file selected. Ready to add.', { exact: true })).toBeVisible();
    await expect(page.getByText('Cloud Saved', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
  test(`dashboard capability denial preserves destination guards at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await dashboard(page);
    await page.evaluate(async () => {
      const p = '/src/store/useXbarStore.ts';
      const { useXbarStore } = await import(p);
      useXbarStore.setState({ currentRole: 'Pending access' });
    });
    await expect(
      page.locator('.xs-hero__actions').getByRole('button', { name: 'Add horse', exact: true }),
    ).toBeDisabled();
    await expect(
      page.locator('.xs-hero__actions').getByRole('button', { name: 'Upload documents', exact: true }),
    ).toBeDisabled();
    await navigate(page, '/app/horses?new=1');
    await expect(page.getByRole('button', { name: 'Create horse record', exact: true })).toBeDisabled();
    await navigate(page, '/app/documents?upload=1');
    await expect(page.getByLabel('Files', { exact: true })).toBeDisabled();
  });
}
test('Medical Lead can upload without gaining horse creation', async ({ page }) => {
  await dashboard(page);
  await page.evaluate(async () => {
    const p = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(p);
    useXbarStore.setState({ currentRole: 'Medical Lead' });
  });
  await expect(
    page.locator('.xs-hero__actions').getByRole('button', { name: 'Add horse', exact: true }),
  ).toBeDisabled();
  await page.locator('.xs-hero__actions').getByRole('button', { name: 'Upload documents', exact: true }).click();
  await expect(page.getByLabel('Files', { exact: true })).toBeEnabled();
});
test('populated priority retains the exact horse and document intent', async ({ page }) => {
  await dashboard(page);
  const id = await page.evaluate(async () => {
    const p = '/src/store/useXbarStore.ts',
      h = '/src/store/xbarStoreHelpers.ts';
    const { useXbarStore } = await import(p);
    const { createHorseRecord } = await import(h);
    const horse = createHorseRecord(
      {
        name: 'Juniper',
        barnName: 'June',
        sex: 'Mare',
        segment: 'Sale Prospect',
        status: 'Pasture',
        owner: 'Synthetic',
        ownerEntity: 'Synthetic',
        barn: 'North',
        pasture: '',
      },
      useXbarStore.getState().workspaceProfile,
    );
    useXbarStore.setState({ horses: [horse] });
    return horse.id;
  });
  const action = page.locator('.xs-hero__actions').getByRole('button', { name: /^Upload .+ for JUNIPER$/ });
  await expect(action).toBeVisible();
  await action.click();
  const url = new URL(page.url());
  expect(url.pathname).toMatch(/\/documents$/);
  expect(url.searchParams.get('horse')).toBe(id);
  expect(url.searchParams.get('upload')).toBe('1');
  expect(url.searchParams.get('from')).toBe('profile');
  expect(url.searchParams.get('requirement')).toBeTruthy();
  await expect(page.getByLabel('Files', { exact: true })).toBeVisible();
});
