import { test, expect } from '@playwright/test';

test('a mobile packet preview respects the selection, hides private files and still requires disclosures', async ({
  page,
}) => {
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
      entities: { horseName: 'Buyer test horse' },
      tags: [],
      localFileKey: 'test-' + i,
    }));
    useXbarStore.setState({ documents });
  });
  const tab = page.getByRole('link', { name: 'Buyer Packet', exact: true });
  await tab.click();
  const packet = page.locator('.packet-detail');
  await expect(packet.getByRole('checkbox')).toHaveCount(2);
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
  expect(
    await page.evaluate(async () => {
      const path = '/src/store/useXbarStore.ts';
      return (await import(/* @vite-ignore */ path)).useXbarStore.getState().salePacketBuilds.length;
    }),
  ).toBe(0);
});
