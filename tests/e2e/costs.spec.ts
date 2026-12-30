import { expect, test, type Page } from '@playwright/test';

async function openSection(page: Page, name: string) {
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page
    .getByRole('navigation', { name: 'All sections', exact: true })
    .getByRole('link', { name, exact: true })
    .click();
}

test.use({ timezoneId: 'America/Chicago' });

test('Costs compares the active roster, keeps receipts in the ranch total, and exports the chosen allocation', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-07-01T04:30:00Z')); // June 30 in Texas.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Test Ranch');
  await page.getByLabel('Ranch name').fill('Test Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.locator('.ranch-home')).toBeVisible();
  const id = await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const format = '/src/lib/format.ts';
    const { localIsoDate } = await import(/* @vite-ignore */ format);
    for (const name of ['Copper Canyon', 'River Song']) {
      const added = store.getState().addHorse({
        name,
        barnName: name,
        segment: 'Show String',
        sex: 'Mare',
        status: 'Pasture',
        owner: 'Test',
        ownerEntity: 'Test',
        barn: 'East',
        pasture: '',
      });
      if (!added.ok) throw Error(added.message);
    }
    const [archived, current] = store.getState().horses;
    const result = store.getState().archiveHorse(archived.id);
    if (!result.ok) throw Error(result.message);
    const then = new Date();
    then.setDate(then.getDate() - 9);
    for (const row of [
      { title: 'Hay', category: 'Feed', amount: 100, quantity: 10, unit: 'bale' },
      { title: 'Exam', category: 'Vet Care', amount: 500, horseId: archived.id },
      { title: 'Trim', category: 'Farrier', amount: 10.25, horseId: current.id },
    ]) {
      const receipt = await store.getState().addExpenseReceipt({
        vendor: 'Test supplier',
        uploadedBy: 'QA',
        receiptDate: localIsoDate(then),
        ...row,
      });
      if (!receipt.ok) throw Error(receipt.message);
    }
    return current.id;
  });
  await openSection(page, 'Costs');
  const main = page.getByRole('main');
  const daily = main.locator('.fin-stat--hero .fin-stat__value');
  await expect(daily).toHaveText('$30.51');
  const include = main.getByRole('checkbox', { name: /Include archived/ });
  await expect(include).toBeChecked();
  await include.click();
  await expect(include).not.toBeChecked();
  await expect(daily).toHaveText('$11.03');
  await expect(main.getByText(/\$500.00 tagged outside/)).toBeVisible();
  await expect(main.getByText(/\$610.25/)).toBeVisible();
  const row = main.getByRole('button', { name: /Copper Canyon/i });
  await expect(row).toContainText('$10.25');
  await expect(row).toContainText('$100.00');
  await expect(main.getByRole('button', { name: /River Song/i })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const download = page.waitForEvent('download');
  await main.getByRole('button', { name: 'Export CSV' }).click();
  const stream = await (await download).createReadStream();
  let csv = '';
  for await (const chunk of stream) csv += chunk.toString();
  expect(csv).toContain('"Allocation","Active unsold horses only"');
  expect(csv).toContain('"Receipts in window (total)","610.25"');
  expect(csv).toContain('"COPPER CANYON","10.25","100","11.03"');
  await row.click();
  await expect(page).toHaveURL(new RegExp('/horses/' + id + '$'));
  await page.goBack();
  await expect(daily).toHaveText('$11.03');
  await include.click();
  await expect(include).toBeChecked();
  await expect(daily).toHaveText('$30.51');
  await openSection(page, 'Feed & Supplies');
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const format = '/src/lib/format.ts';
    const { localIsoDate } = await import(/* @vite-ignore */ format);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const base = { title: 'Hay', category: 'Feed', amount: 900, vendor: 'Test', uploadedBy: 'QA' };
    store.setState({
      expenseReceipts: [
        { ...base, id: 'future', title: 'Future', receiptDate: localIsoDate(tomorrow) },
        { ...base, id: 'invalid', title: 'Invalid', receiptDate: '2026-02-30' },
        { ...base, id: 'today', title: 'Today', receiptDate: localIsoDate(), amount: 21.59 },
      ],
    });
  });
  await expect(main.getByText('$21.59', { exact: true })).toHaveCount(2);
  await expect(main.getByText('$10.80', { exact: true })).toBeVisible();
  await expect(main.getByText(/Future|Invalid/)).toHaveCount(0);
  // The open page crosses both a day and a month boundary without editing a receipt.
  await page.clock.setFixedTime(new Date('2026-07-01T05:30:00Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(main.getByText('Future', { exact: true })).toBeVisible();
  await expect(main.getByText('$900.00', { exact: true })).toHaveCount(2);
  await expect(main.getByText('$230.40', { exact: true })).toBeVisible();
  await expect(main.getByText('Invalid', { exact: true })).toHaveCount(0);
});
