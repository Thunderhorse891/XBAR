import { expect, test } from '@playwright/test';

test('weather shares only a deliberate search and never the workspace name on entry', async ({ page }) => {
  const searches: (string | null)[] = [];
  await page.route('https://geocoding-api.open-meteo.com/**', async (route) => {
    searches.push(new URL(route.request().url()).searchParams.get('name'));
    await route.fulfill({ json: { results: [] } });
  });
  await page.route('https://api.open-meteo.com/**', (route) => route.abort());
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Example LLC');
  await page.getByLabel('Ranch name').fill('Private Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.locator('.ranch-home').getByRole('heading', { name: 'Private Ranch' })).toBeVisible();
  await page.goto('/app/weather');
  const field = page.getByPlaceholder('Weatherford, TX');
  await expect(field).toHaveValue('');
  await expect(page.getByText(/Open-Meteo receives/)).toBeVisible();
  expect(searches).toEqual([]);
  const location = page.getByRole('button', { name: 'Use my location' });
  const permission = page.getByRole('checkbox', { name: 'Allow device location for this visit' });
  await expect(location).toBeDisabled();
  await permission.check();
  await expect(location).toBeEnabled();
  await permission.uncheck();
  await expect(location).toBeDisabled();
  await field.fill('Taylor');
  await page.getByRole('button', { name: 'Load weather' }).click();
  await expect(page.getByText(/No weather match/)).toBeVisible();
  expect(searches).toEqual(['Taylor']);
});
