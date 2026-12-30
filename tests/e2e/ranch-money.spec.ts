import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Synthetic Money Review');
  await page.getByLabel('Ranch name').fill('Synthetic Money Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);

  await page.evaluate(async () => {
    const storePath = '/src/store/useXbarStore.ts';
    const formatPath = '/src/lib/format.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ storePath);
    const { localIsoDate } = await import(/* @vite-ignore */ formatPath);
    const store = useXbarStore.getState();
    const horses = ['Agreed', 'Unpriced'].map((name) => {
      const result = store.addHorse({
        name,
        barnName: name,
        segment: 'Show String',
        sex: 'Mare',
        status: 'Sale Prep',
        owner: 'Synthetic',
        ownerEntity: 'Synthetic',
        barn: 'Main',
        pasture: '',
      });
      if (!result.ok) throw new Error(result.message);
      return useXbarStore.getState().horses[0];
    });
    const today = localIsoDate();
    const receipt = { title: 'Hay', vendor: 'Test vendor', category: 'Feed', uploadedBy: 'Admin', receiptDate: today };
    useXbarStore.setState({
      subscription: {
        ...store.subscription,
        tier: 'Ranch Ops',
        purchasedTier: 'Ranch Ops',
        billingState: 'Manual Billing',
      },
      salesLeads: horses.map((horse, i) => ({
        id: 'sale-' + i,
        horseId: horse.id,
        name: 'Synthetic buyer',
        channel: 'Referral',
        stage: 'Closed',
        outcome: 'Won',
        lastTouch: today,
        offerAmount: i ? 0 : 8500,
        depositStatus: 'Due',
        depositAmount: 1500,
      })),
      expenseReceipts: [
        { ...receipt, id: 'today', amount: 12.35 },
        { ...receipt, id: 'past', amount: 27.65, receiptDate: '2001-01-01' },
        { ...receipt, id: 'future', amount: 900, receiptDate: '2099-01-01' },
        { ...receipt, id: 'bad', amount: 800, receiptDate: '2026-02-31' },
      ],
    });
    history.pushState({}, '', '/app/financials');
    dispatchEvent(new PopStateEvent('popstate'));
  });
});

test('Money separates agreements from cash and opens the receipts behind recorded spending', async ({ page }) => {
  const money = page.getByRole('region', { name: 'Ranch money' });
  await expect(page.getByText('Payment collection is not tracked', { exact: false }).first()).toBeVisible();
  const sales = money.locator('summary').filter({ hasText: 'Agreed sales' });
  await expect(sales).toContainText('$8,500.00');
  await expect(sales).toContainText('1 missing');
  await sales.click();
  await expect(money.getByRole('button', { name: /Unpriced/i })).toContainText('Price unknown');
  const receipts = money.getByRole('button', { name: /Bills & receipts/ });
  await expect(receipts).toContainText('$40.00');
  await expect(receipts).toContainText('$12.35 this month');
  await expect(receipts).toContainText('2 excluded');
  await expect(money).not.toContainText('$1,500');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await receipts.click();
  await expect(page.getByRole('heading', { name: 'Bills & receipts' })).toBeVisible();
  await expect(page.getByText(/Excluded from totals/)).toHaveCount(2);
  await expect(page.locator('.command-brief__evidence')).toContainText('$12.35');
  await page.goBack();
  await page.getByRole('button', { name: 'Log receipt', exact: true }).click();
  await expect(page.getByLabel('Receipt label')).toBeVisible();
  await expect(page.getByLabel('Receipt file')).toBeVisible();
});

test('Manual revenue updates replace totals, and paying one bill keeps one expense after reload', async ({ page }) => {
  const money = page.getByRole('region', { name: 'Ranch money' });
  await expect(money.getByRole('button', { name: 'Add bill' })).toBeVisible();
  const revenue = money.locator('summary').filter({ hasText: 'Revenue received' });
  await expect(revenue).toContainText('No payments recorded');
  await revenue.click();
  await money.getByRole('button', { name: 'Record payment' }).click();
  await money.getByLabel('Total received').fill('1500.25');
  await money.getByLabel('Last payment date').fill('2020-02-05');
  await money.getByRole('button', { name: 'Save received total' }).click();
  await expect(revenue).toContainText('$1,500.25');
  await money.getByRole('button', { name: 'Update payment' }).click();
  await expect(money.getByLabel('Last payment date')).toHaveValue('2020-02-05');
  await money.getByLabel('Total received').fill('2200.50');
  await money.getByRole('button', { name: 'Save received total' }).click();
  await expect(revenue).toContainText('$2,200.50');
  const bills = money.locator('summary').filter({ hasText: 'Bills due' });
  await expect(bills).toContainText('No bills recorded');
  await bills.click();
  await money.getByRole('button', { name: 'Add bill' }).click();
  await page.getByLabel('Bill label').fill('New hay');
  await page.getByLabel('Vendor', { exact: true }).fill('Local supplier');
  await page.getByLabel('Amount', { exact: true }).fill('109.22');
  await page.getByLabel('Due date').fill(await page.getByLabel('Bill date').inputValue());
  await page.getByRole('button', { name: 'Save unpaid bill' }).click();
  await expect(page.getByText('Bill saved on this device', { exact: true })).toBeVisible();
  await page.goBack();
  await expect(bills).toContainText('$109.22');
  await bills.click();
  await money.getByRole('button', { name: 'Mark paid' }).click();
  await money.getByRole('button', { name: 'Confirm paid in full' }).click();
  await expect(bills).toContainText('$0.00');
  await expect(money.getByRole('button', { name: 'Reopen bill' })).toBeEnabled();
  await page.reload();
  await expect(bills).toContainText('$0.00');
  await expect(revenue).toContainText('$2,200.50');
  await expect(money.getByRole('button', { name: /Bills & receipts/ })).toContainText('$149.22');
  await revenue.click();
  // WebKit retains layout boxes inside collapsed details. Check both histories
  // by the records they belong to, independent of the other disclosure's state.
  const saleHistory = money.locator('.fin-entry').filter({ hasText: 'AGREED' }).locator('.fin-history');
  await saleHistory.getByText('Payment history', { exact: true }).click();
  await expect(saleHistory.getByText(/\$1,500\.25/)).toBeVisible();
  await expect(saleHistory.getByText(/\$2,200\.50/)).toBeVisible();
  await bills.click();
  const billHistory = money.locator('.fin-entry').filter({ hasText: 'New hay' }).locator('.fin-history');
  await billHistory.getByText('Payment history', { exact: true }).click();
  await expect(billHistory.getByText(/\$109\.22/)).toBeVisible();
  await money.getByRole('button', { name: 'Reopen bill' }).click();
  await money.getByRole('button', { name: 'Confirm reopening' }).click();
  await expect(bills).toContainText('$109.22');
  await expect(money.getByRole('button', { name: /Bills & receipts/ })).toContainText('$149.22');
});

test('Cash edits refuse stale, duplicate, malformed and unauthorized requests', async ({ page }) => {
  await expect(page.getByRole('region', { name: 'Ranch money' })).toBeVisible();
  const results = await page.evaluate(async () => {
    const storePath = '/src/store/useXbarStore.ts';
    const formatPath = '/src/lib/format.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ storePath);
    const { localIsoDate } = await import(/* @vite-ignore */ formatPath);
    const day = localIsoDate();
    const state = useXbarStore.getState();
    const sale = state.salesLeads[0];
    const record = state.recordSettlement;
    const input = { source: sale, amountCents: 5000, on: day };
    const invalid = [
      record({ ...input, amountCents: 850001 }).ok,
      record({ ...input, amountCents: 0.5 }).ok,
      record({ ...input, on: '2099-01-01' }).ok,
      record({ ...input, on: '2026-02-30' }).ok,
      record({ ...input, source: state.expenseReceipts[0] }).ok,
      record({ ...input, source: state.salesLeads[1] }).ok,
    ];
    useXbarStore.setState({ currentRole: 'Medical Lead' });
    invalid.push(record(input).ok);
    useXbarStore.setState({ currentRole: 'Admin', subscription: { ...state.subscription, tier: 'Starter' } });
    invalid.push(record(input).ok);
    useXbarStore.setState({ subscription: state.subscription });
    const accepted = record(input).ok;
    invalid.push(record(input).ok);
    invalid.push(record({ ...input, source: useXbarStore.getState().salesLeads[0] }).ok);
    invalid.push(state.updateSalesLead(sale.id, { outcome: 'Lost' }).ok);
    const backup = useXbarStore.getState().exportWorkspaceBackup().workspace;
    return {
      accepted,
      invalid,
      history: backup.salesLeads[0].paymentHistory,
      untouched: backup.expenseReceipts[0].paymentHistory === undefined,
    };
  });
  expect(results.accepted).toBe(true);
  expect(results.invalid.every((ok: boolean) => !ok)).toBe(true);
  expect(results.history).toMatchObject([{ amountCents: 5000 }]);
  expect(results.untouched).toBe(true);
});

test('Duplicate bill review requires an explicit choice and opens the matching bill', async ({ page }) => {
  const money = page.getByRole('region', { name: 'Ranch money' });
  const bills = money.locator('summary').filter({ hasText: 'Bills due' });
  await bills.click();
  await money.getByRole('button', { name: 'Add bill' }).click();
  async function enterBill() {
    await page.getByLabel('Bill label').fill('Hay');
    await page.getByLabel('Vendor', { exact: true }).fill('Test vendor');
    await page.getByLabel('Amount', { exact: true }).fill('12.35');
    await page.getByLabel('Due date').fill(await page.getByLabel('Bill date').inputValue());
    await page.getByRole('button', { name: 'Save unpaid bill' }).click();
    await expect(page.getByText('Possible duplicate')).toBeVisible();
  }
  await enterBill();
  await page.getByLabel('Bill label').press('Enter');
  await expect(page.getByText('Possible duplicate')).toBeVisible();
  await page.getByRole('button', { name: 'Add as a separate cost' }).click();
  await expect(page.getByText('Bill saved on this device', { exact: true })).toBeVisible();
  await enterBill();
  await page.getByRole('button', { name: 'Review existing bill' }).click();
  await expect(bills).toContainText('$12.35');
  await expect(money.getByRole('button', { name: 'Mark paid' })).toBeVisible();
  await expect(money.getByRole('button', { name: /Bills & receipts/ })).toContainText('$52.35');
});
