import { test, expect, type Page } from '@playwright/test';

async function setupMobileWorkspace(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => window.localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  for (const [label, value] of [
    ['XBAR LLC', 'Synthetic Sale'],
    ['Primary Ranch', 'Example Ranch'],
    ['Ranch manager', 'Test Manager'],
    ['ops@yourranch.com', 'qa@example.test'],
  ])
    await page.getByPlaceholder(label).fill(value);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/app$/);
}

test('mobile first horse explains missing fields and persists after refresh', async ({ page }, testInfo) => {
  await setupMobileWorkspace(page);
  await page.getByRole('button', { name: 'Add your first horse' }).click();
  await page.getByLabel('Registered name').fill('Blue Moon');
  const save = page.getByRole('button', { name: 'Create horse record', exact: true }).last();
  await expect(save).toBeDisabled();
  await expect(page.getByText(/Barn name is required/)).toBeVisible();
  await page.getByLabel('Barn name').fill('Blue');
  await page.getByLabel('Legal owner').fill('Example Ranch');
  await page.getByLabel('Owner entity').fill('Example Ranch');
  await save.click();
  await expect(page.getByText(/^Blue Moon$/i).first()).toBeVisible();
  await page.reload();
  await expect(page.getByText(/^Blue Moon$/i).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('horse-after-reload.png') });
});

test('phone roster has one clear action per task and keeps horse details on collapse', async ({ page }, testInfo) => {
  await setupMobileWorkspace(page);
  await page.goto('/app/horses');
  const roster = page.locator('.hc-workspace');
  const add = roster.getByRole('button', { name: 'Add Horse', exact: true });
  const upload = roster.getByRole('link', { name: 'Upload Documents', exact: true });
  await expect(add).toBeVisible();
  await expect(roster.getByRole('button')).toHaveCount(1);
  await expect(roster.getByRole('link')).toHaveCount(1);
  for (const action of [add, upload]) {
    await expect(action).toBeInViewport({ ratio: 1 });
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await page.screenshot({ path: testInfo.outputPath('horse-roster-empty.png') });
  await upload.click();
  await expect(page).toHaveURL(/\/documents\?upload=1$/);
  await page.goBack();
  await add.click();
  await expect(add).toHaveCount(0);
  const save = roster.getByRole('button', { name: 'Create horse record', exact: true });
  await expect(save).toBeDisabled();
  const saveBounds = await save.boundingBox();
  const nav = await page.getByRole('navigation', { name: 'Mobile navigation' }).boundingBox();
  expect(saveBounds!.y + saveBounds!.height).toBeLessThanOrEqual(nav!.y);
  await page.getByLabel('Registered name').fill('Luna de Málaga');
  await page.getByLabel('Barn name').fill('Luna');
  const more = roster.locator('summary');
  await more.click();
  await page.getByLabel('Registration number', { exact: true }).fill('ML123');
  await more.click();
  await expect(save).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('horse-ready-to-create.png') });
  await save.click();
  await expect(page).toHaveURL(/\/horses\/[^/]+$/);
  await page.goto('/app/horses');
  const search = page.getByRole('textbox', { name: 'Search horse records' });
  const review = page.getByRole('button', { name: 'Quick review LUNA DE MÁLAGA', exact: true });
  await expect(page.getByRole('tab', { name: 'List', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(search).toBeInViewport({ ratio: 1 });
  await expect(review).toBeInViewport({ ratio: 1 });
  await expect(review).toContainText('ML123');
  await page.screenshot({ path: testInfo.outputPath('horse-roster-mobile.png') });
  await page.getByRole('button', { name: 'Sale readiness overview' }).click();
  await expect(roster.getByText('Sale checks met')).toBeVisible();
  await page.getByRole('button', { name: 'Sale readiness overview' }).click();
  await search.fill('malaga');
  await expect(review).toBeVisible();
  await search.fill('unrelated');
  await expect(review).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(search).toBeFocused();
  await expect(review).toBeVisible();
  await page.getByRole('tab', { name: 'Cards', exact: true }).click();
  await page.reload();
  await expect(page.locator('.horse-card')).toHaveCount(1);
});
