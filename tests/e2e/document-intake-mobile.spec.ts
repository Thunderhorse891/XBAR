import { expect, test } from '@playwright/test';

test('seller adds records in separate picks, removes an extra, finds the right original and opens its review', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => window.localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByPlaceholder('XBAR LLC').fill('Synthetic Sale');
  await page.getByPlaceholder('Primary Ranch').fill('Test Ranch');
  await page.getByPlaceholder('Ranch manager').fill('Test Manager');
  await page.getByPlaceholder('ops@yourranch.com').fill('manager@example.test');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/app$/);
  await page.goto('/app/documents?stage=Upload');
  const picker = page.getByLabel('Files', { exact: true });
  const subject = (name: string) => ({
    name: name + '.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Certificate of registration\nRegistered name: ' + name),
  });
  await picker.setInputFiles([subject('Laurel'), subject('Removed')]);
  await picker.setInputFiles(subject('Larkspur'));
  await expect(page.getByText('Laurel.txt', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Removed.txt' }).click();
  const add = page.getByRole('button', { name: 'Add docs', exact: true });
  await expect(add).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('picked-documents.png') });
  await add.click();
  await expect(page.getByRole('status').filter({ hasText: '2 files entered' })).toBeVisible();
  await page.getByRole('tab', { name: /Library/ }).click();
  const search = page.getByRole('searchbox', { name: 'Search documents' });
  await search.fill('Lark');
  const target = page.getByRole('row', { name: /Larkspur library actions/ });
  await expect(target).toBeVisible();
  await expect(page.getByRole('row', { name: /Laurel library actions/ })).toHaveCount(0);
  await search.fill('');
  await expect(page.getByRole('row', { name: /Laurel library actions/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Removed library actions/ })).toHaveCount(0);
  await target.getByRole('button', { name: 'Review' }).click();
  const review = page.getByRole('group', { name: /Larkspur review actions/ });
  await expect(review).toBeFocused();
  await review.getByText('Check source and dates').click();
  await expect(review.getByText('Page 1')).toBeVisible();
  await expect(page.getByRole('group', { name: /Laurel review actions/ }).getByText('Page 1')).toBeHidden();
  await page.screenshot({ path: info.outputPath('source.png') });
  const link = new URL(page.url());
  expect(link.searchParams.get('record')).toBeTruthy();
  await page.reload();
  await expect(review).toBeFocused();
  link.searchParams.set('stage', 'Library');
  await page.goto(link.href);
  await expect(target).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.goto('/app');
  await expect(page.locator('.inbox-action')).toHaveCount(2);
  const entry = page.locator('.inbox-action').filter({ hasText: 'Larkspur' });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(review).toBeFocused();
  expect(new URL(page.url()).searchParams.get('record')).toBe(link.searchParams.get('record'));
});
