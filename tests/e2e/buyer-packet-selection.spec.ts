import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => window.localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByPlaceholder('XBAR LLC').fill('Packet test');
  await page.getByPlaceholder('Primary Ranch').fill('Packet Test Ranch');
  await page.getByPlaceholder('Ranch manager').fill('Test Manager');
  await page.getByPlaceholder('ops@yourranch.com').fill('packet-test@example.test');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ path);
    const horse = useXbarStore.getState().addHorse({
      name: 'Buyer test horse',
      barnName: 'Test',
      segment: 'Sale Prospect',
      sex: 'Mare',
      status: 'Pasture',
      owner: 'Test',
      ownerEntity: 'Test',
      barn: 'West',
      pasture: '',
    });
    if (!horse.ok) throw new Error(horse.message);
    const exam = new Date();
    exam.setDate(exam.getDate() - 355);
    const documents = ['Registration', 'Coggins', 'Breeding Contract', 'Insurance'].map((type, i) => ({
      id: 'packet-' + i,
      type,
      title: type,
      horseId: horse.id,
      state: i === 3 ? 'Needs Review' : 'Ready',
      source: 'Manual Upload',
      uploadedAt: new Date().toISOString(),
      uploadedBy: 'Test',
      confidence: 1,
      duplicateRisk: 'Low',
      entities: {
        horseName: 'Buyer test horse',
        ...(type === 'Coggins' ? { examDate: exam.toISOString().slice(0, 10) } : {}),
      },
      tags: [],
      localFileKey: 'test-' + i,
    }));
    useXbarStore.setState({ documents });
  });
});

test('a mobile packet preview respects the selection, hides private files and still requires disclosures', async ({
  page,
}) => {
  const tab = page.getByRole('link', { name: 'Buyer Packet', exact: true });
  await tab.click();
  const packet = page.locator('.packet-detail');
  await expect(packet.getByRole('checkbox')).toHaveCount(2);
  await expect(packet.locator('.packet-option time')).toHaveCount(1);
  await expect(packet.locator('.packet-option').filter({ hasText: 'Coggins' }).locator('time')).toBeVisible();
  await expect(packet).not.toContainText('Breeding Contract');
  await expect(packet).not.toContainText('Insurance');
  await packet.getByRole('checkbox', { name: 'Include Coggins' }).uncheck();
  await expect(packet).toContainText('1 of 2');
  await packet.getByRole('button', { name: 'Save draft' }).click();
  await page.getByRole('link', { name: 'Horses', exact: true }).click();
  await tab.click();
  await expect(packet.getByRole('checkbox', { name: 'Include Coggins' })).not.toBeChecked();
  await packet.getByRole('button', { name: 'Preview packet' }).click();
  const preview = page.getByRole('dialog', { name: 'Buyer preview' });
  await expect(preview).toContainText('Registration');
  await expect(preview).not.toContainText('Coggins');
  await preview.getByRole('button', { name: 'Build packet' }).click();
  const wizard = page.getByRole('dialog', { name: 'Buyer Packet' });
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard).toContainText('Ownership review needed');
  await expect(wizard.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await page.goBack();
  await expect(wizard).toBeHidden();
  await packet.getByRole('checkbox', { name: 'Include Coggins' }).check();
  await packet.getByRole('checkbox', { name: 'Include Registration' }).uncheck();
  await packet.getByRole('button', { name: 'Save draft' }).click();
  await page.goForward();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('button', { name: 'Review ownership requirements' }).first().click();
  await expect(page).toHaveURL(/\/ownership\?horse=/);
  const savedIds = await page.evaluate(async () => {
    const lib = '/src/lib/';
    const { readPacketDraft } = await import(/* @vite-ignore */ lib + 'salePacketDraft.ts');
    const { vaultOwnerId } = await import(/* @vite-ignore */ lib + 'vaultOwner.ts');
    return readPacketDraft('local:' + vaultOwnerId(), new URL(location.href).searchParams.get('horse'))?.selectedDocIds;
  });
  expect(savedIds).toEqual(['packet-1']);
  expect(
    await page.evaluate(async () => {
      const path = '/src/store/useXbarStore.ts';
      return (await import(/* @vite-ignore */ path)).useXbarStore.getState().salePacketBuilds.length;
    }),
  ).toBe(0);
});

test('a current renewal never hides an older selectable file’s expiry warning', async ({ page }) => {
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    const paper = store.getState().documents[1];
    const dated = (id: string, title: string, daysAgo: number) => ({
      ...paper,
      id,
      title,
      localFileKey: id,
      entities: { ...paper.entities, examDate: new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10) },
    });
    store.setState({
      documents: [
        dated('one', 'Old Coggins', 410),
        dated('two', 'Recent Coggins', 355),
        dated('three', 'Current renewal', 30),
      ],
    });
  });
  await page.getByRole('link', { name: 'Buyer Packet', exact: true }).click();
  const options = page.locator('.packet-detail .packet-option');
  await expect(options).toHaveCount(3);
  await expect(options.filter({ hasText: 'Old Coggins' }).locator('time')).toHaveText('Overdue');
  await expect(options.filter({ hasText: 'Recent Coggins' }).locator('time')).toHaveAttribute(
    'datetime',
    /^\d{4}-\d{2}-\d{2}$/,
  );
  await expect(options.filter({ hasText: 'Current renewal' }).locator('time')).toHaveCount(0);
});
