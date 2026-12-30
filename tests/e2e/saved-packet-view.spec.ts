import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

test('saved buyer packets reopen on a phone without popups, sharing or another build', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem('xbar-command-center-entry', 'true');
  });
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Redbud');
  await page.getByLabel('Ranch name').fill('Redbud Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Redbud Ranch' })).toBeVisible();

  const signed = 'https://buyer.example.invalid/packet.pdf';
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Saved buyer copy', { x: 34, y: 760 });
  const bytes = Buffer.from(await pdf.save());
  let reads = 0;
  let builds = 0;
  await page.route('**/api/sale-packets', (route) => {
    builds++;
    return route.abort();
  });
  await page.route(signed, (route) =>
    ++reads === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({
          body: bytes,
          contentType: 'application/pdf',
          headers: { 'Access-Control-Allow-Origin': '*' },
        }),
  );

  await page.evaluate(async (downloadUrl) => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { useXbarStore: store } = await load('/src/store/useXbarStore.ts');
    const { storeLocalFile } = await load('/src/lib/localFileVault.ts');
    const { vaultOwnerId } = await load('/src/lib/vaultOwner.ts');
    const { buildValidatedLocalSalePacket } = await load('/src/lib/localSalePacketGenerator.ts');
    store.getState().addHorse({
      name: 'Copper Canyon',
      barnName: 'Copper',
      segment: 'Show String',
      sex: 'Mare',
      status: 'Pasture',
      owner: 'Test',
      ownerEntity: 'Test',
      barn: 'East',
      pasture: '',
    });
    const {
      horses: [horse],
      workspaceProfile,
    } = store.getState();
    const packet = await buildValidatedLocalSalePacket({
      horse,
      workspaceProfile,
      documents: [],
      selectedDocumentIds: [],
      generatedBy: 'Admin',
      now: new Date('2026-01-10T15:00:00Z'),
    });
    const save = (owner: string, generated = true) =>
      storeLocalFile(new Blob([packet.html], { type: 'text/html' }), packet.fileName, 'text/html', owner, {
        generated,
      });
    const base = {
      horseId: horse.id,
      createdAt: '2026-01-10T15:00:00Z',
      createdBy: 'Admin',
      watermark: '',
      documentIds: [],
      includesBillOfSale: false,
      status: 'generated',
      fileName: packet.fileName,
    };
    store.setState({
      salePacketBuilds: [
        { ...base, id: 'cloud', buyerName: 'First buyer', downloadUrl, fileName: 'packet.pdf' },
        { ...base, id: 'local', buyerName: 'Second buyer', localFileKey: await save(vaultOwnerId()) },
        { ...base, id: 'foreign', buyerName: 'Third buyer', localFileKey: await save('other-workspace') },
        { ...base, id: 'upload', buyerName: 'Fourth buyer', localFileKey: await save(vaultOwnerId(), false) },
      ],
    });
  }, signed);
  await page
    .getByRole('navigation', { name: 'Mobile navigation' })
    .getByRole('link', { name: 'Buyer Packet', exact: true })
    .click();
  const jump = page.getByRole('button', { name: /Saved packets/ });
  await expect(jump).toBeInViewport();
  await jump.click();
  const row = (buyer: string) =>
    page
      .locator('.packet-saved')
      .filter({ hasText: buyer })
      .getByRole('button', { name: /View packet/ });
  const viewer = page.getByRole('dialog', { name: /Saved packet/ });
  await row('First buyer').click();
  await viewer.getByRole('button', { name: 'Retry preview' }).click();
  await expect(viewer.locator('canvas')).toBeVisible();
  await viewer.getByRole('button', { name: 'Read page text' }).click();
  await expect(viewer.getByText('Saved buyer copy')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Copy Private Link' })).toHaveCount(0);
  await viewer.getByRole('button', { name: 'Done', exact: true }).click();
  // Match production restrictions. Fetching a local object URL would fail.
  await page.evaluate(() => {
    const policy = document.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "connect-src 'self' https: wss:; frame-src 'self'";
    document.head.appendChild(policy);
  });
  await row('Second buyer').click();
  const original = viewer.frameLocator('iframe');
  await expect(original.getByRole('heading', { name: 'Copper Canyon' })).toBeVisible();
  await expect(original.locator('script, [href], #xbar-verify-btn')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for (const buyer of ['Third buyer', 'Fourth buyer']) {
    await viewer.getByRole('button', { name: 'Done', exact: true }).click();
    await row(buyer).click();
    await expect(viewer.getByRole('alert')).toBeVisible();
    await expect(viewer.locator('iframe,canvas')).toHaveCount(0);
  }
  await viewer.getByRole('button', { name: 'Done', exact: true }).click();
  await row('Second buyer').click();
  await expect(viewer.locator('iframe')).toBeVisible();
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ path);
    useXbarStore.setState({ currentRole: 'Ranch Manager' });
  });
  await expect(viewer).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
  expect(builds).toBe(0);
  expect(reads).toBe(2);
  expect(
    await page.evaluate(async () => {
      const path = '/src/store/useXbarStore.ts';
      const { useXbarStore } = await import(/* @vite-ignore */ path);
      return useXbarStore.getState().subscription.usage.salePacketsGenerated;
    }),
  ).toBe(0);
});
