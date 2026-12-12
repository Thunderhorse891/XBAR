import { expect, test } from '@playwright/test';

test('Documents phone capture remains disabled without an authenticated upload role', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('xbar-command-center-entry', 'true');
    localStorage.setItem(
      'xbar-live-workspace',
      JSON.stringify({
        state: {
          workspaceProfile: { ranchName: 'Synthetic capture fixture', setupCompleteAt: '2026-09-01T00:00:00.000Z' },
        },
        version: 0,
      }),
    );
  });
  await page.goto('/app/documents?upload=1');
  const camera = page.getByLabel('Capture document photo', { exact: true });
  await expect(camera).toBeVisible();
  await expect(camera).toHaveAttribute('capture', 'environment');
  await expect(camera).toBeDisabled();
  await expect(page.getByLabel('Files', { exact: true })).toBeDisabled();
  await expect(page.getByText('Choose files to begin.', { exact: true })).toBeVisible();
  await expect(page.getByText('Cloud Saved', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add docs', exact: true })).toBeDisabled();
});
