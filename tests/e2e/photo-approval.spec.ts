import { test, expect } from '@playwright/test';

test('a registration photo fills only approved blanks and the reviewed file reopens after reload', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Double Creek');
  await page.getByLabel('Ranch name').fill('Double Creek Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Add Horse', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await drawer.getByPlaceholder(/Copper Canyon/i).fill('Mesa Sunrise');
  await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page).toHaveURL(/horses\//);
  await page.getByRole('link', { name: 'Home', exact: true }).first().click();
  await main.getByRole('button', { name: 'Upload Records', exact: true }).click();
  const source = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1900;
    canvas.height = 790;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 1900, 790);
    ctx.fillStyle = 'black';
    ctx.font = 'bold 64px Arial';
    [
      'CERTIFICATE OF REGISTRATION',
      'Registered Name: MESA SUNRISE',
      'Registration Number: 5544332',
      'Color: Bay',
      'Sire: RED RIVER',
      'Dam: BLUE MOON',
    ].forEach((line, i) => ctx.fillText(line, 70, 112 + i * 115));
    return canvas.toDataURL();
  });
  const picker = page.waitForEvent('filechooser');
  await main.getByRole('button', { name: 'Take photo' }).click();
  const camera = await picker;
  expect(camera.isMultiple()).toBe(false);
  expect(await camera.element().getAttribute('capture')).toBe('environment');
  await camera.setFiles({
    name: 'scan.png',
    mimeType: 'image/png',
    buffer: Buffer.from(source.split(',')[1], 'base64'),
  });
  await expect(main.getByLabel('Files', { exact: true })).toHaveAttribute('multiple', '');
  await expect(main.getByLabel('Files', { exact: true })).not.toHaveAttribute('capture', 'environment');
  await main.getByRole('button', { name: 'Upload for Review', exact: true }).click();
  const actions = main.locator('.cd-detail');
  await expect(actions).toContainText('5544332', { timeout: 60_000 });
  await expect(actions.getByLabel('Assign horse').locator('option:checked')).toContainText(/mesa sunrise/i);
  await expect(actions.getByText('Fill empty field').first()).toBeVisible();
  await actions.getByRole('button', { name: 'Approve horse details' }).click();
  await expect(page.getByText('Facts applied to record', { exact: true })).toBeVisible();
  await actions.getByRole('button', { name: 'Approve file', exact: true }).click();
  await expect(main.getByText('scan.png approved')).toBeVisible();
  await main.getByRole('link', { name: 'Review horse details' }).click();
  await page.reload();
  await expect(actions).toContainText('Already on record');
  await expect(actions).toContainText('5544332');
  await expect(actions.getByRole('button', { name: 'Approve file' })).toHaveCount(0);
  await actions.getByRole('link', { name: 'Open horse' }).click();
  await expect(main.locator('.xs-objhead__name')).toHaveText(/mesa sunrise/i);
});
