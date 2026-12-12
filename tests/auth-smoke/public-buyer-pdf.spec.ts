import { expect, test, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFArray, PDFRawStream } from 'pdf-lib';

test.use({ serviceWorkers: 'block' });
const sharePath = '/profiles/synthetic-buyer-horse';
const payload = {
  horse: {
    id: 'synthetic-buyer-horse',
    name: 'Fictional Buyer Horse',
    barnName: '',
    breed: 'Quarter Horse',
    registry: '',
    registered: false,
    age: 4,
    sex: 'Mare',
    color: 'Bay',
    markings: '',
    profileImage: '',
    bloodline: { sire: '', dam: '', family: '' },
    gallery: [],
    medicalNotes: 'PRIVATE MEDICAL',
    insuredValue: 987654,
    sale: {
      listingState: 'Listed',
      askPrice: 1000,
      buyerConfidence: 92,
      inquiryCount: 2,
      watchlistCount: 3,
      socialReady: false,
    },
    readiness: { score: 45, packetStatus: 'Needs Review', blockers: ['PRIVATE BLOCKER'] },
  },
  documents: [],
  sharedListing: {
    id: 'synthetic-listing',
    horseId: 'synthetic-buyer-horse',
    sharePath,
    accessMode: 'Private Token',
    state: 'Active',
    channels: [],
    updatedAt: '2026-12-03T00:00:00Z',
    shareToken: 'synthetic-share-token',
  },
};
async function listing(page: Page, resolve: () => typeof payload | null = () => payload) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:4178(?:\/|$))/, (route) => route.abort());
  let resolves = 0,
    inquiries = 0;
  await page.route('**/rest/v1/rpc/xbar_resolve_public_listing', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ p_share_path: sharePath, p_share_token: 'synthetic-share-token' });
    resolves++;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(resolve()) });
  });
  await page.route('**/rest/v1/rpc/xbar_track_public_share_view', (route) => route.fulfill({ json: true }));
  await page.route('**/api/buyer/inquiries', async (route) => {
    inquiries++;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto(`/app${sharePath}?t=synthetic-share-token`);
  return { resolves: () => resolves, inquiries: () => inquiries };
}
async function chooseDownload(page: Page) {
  await page.getByRole('button', { name: 'Get buyer PDF', exact: true }).click();
  await page.getByLabel('Your name', { exact: true }).fill('Fictional Buyer');
}
for (const width of [390, 1440]) {
  test(`public buyer control saves a branded privacy-safe PDF at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      const original = URL.createObjectURL;
      (window as Window & { savedBlobTypes?: string[] }).savedBlobTypes = [];
      URL.createObjectURL = function (blob) {
        (window as Window & { savedBlobTypes?: string[] }).savedBlobTypes!.push(
          blob instanceof Blob ? blob.type : 'media-source',
        );
        return original.call(URL, blob);
      };
    });
    const calls = await listing(page);
    await chooseDownload(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download PDF', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('xbar-buyer-packet-fictional-buyer-horse.pdf');
    expect(await download.failure()).toBeNull();
    const bytes = await readFile((await download.path())!);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const pdf = await PDFDocument.load(bytes);
    let text = '',
      images = 0;
    for (const sheet of pdf.getPages()) {
      images += sheet.node.Resources()?.toString().includes('XObject') ? 1 : 0;
      const contents = sheet.node.Contents();
      const streams =
        contents instanceof PDFArray ? contents.asArray().map((entry) => pdf.context.lookup(entry)) : [contents];
      for (const stream of streams) {
        if (!(stream instanceof PDFRawStream)) continue;
        for (const match of inflateSync(stream.getContents())
          .toString('latin1')
          .matchAll(/<([0-9A-Fa-f]*)> Tj/g))
          text += new TextDecoder('windows-1252').decode(Buffer.from(match[1], 'hex')) + '\n';
      }
    }
    expect(text).toContain('Fictional Buyer Horse');
    expect(text).toContain('Quarter Horse');
    expect(text).not.toMatch(
      /Record complete|45%|92%|buyer confidence|PRIVATE MEDICAL|PRIVATE BLOCKER|987654|storagePath|https?:/i,
    );
    expect(images).toBeGreaterThan(0);
    expect(await page.evaluate(() => (window as Window & { savedBlobTypes?: string[] }).savedBlobTypes)).toContain(
      'application/pdf',
    );
    expect(calls.resolves()).toBe(2);
    await expect.poll(calls.inquiries).toBe(1);
    await writeFile(info.outputPath(download.suggestedFilename()), bytes);
  });
}
test('revoked share refuses cached PDF and retries only after fresh resolver approval', async ({ page }) => {
  let allowed = true;
  const calls = await listing(page, () => (allowed ? payload : null));
  await chooseDownload(page);
  allowed = false;
  const downloads: string[] = [];
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'This share link is unavailable' })).toBeVisible();
  expect(calls.resolves()).toBe(2);
  expect(calls.inquiries()).toBe(0);
  expect(downloads).toEqual([]);
  allowed = true;
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download PDF', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  expect(calls.resolves()).toBe(3);
});
test('invalid share has no buyer download control', async ({ page }) => {
  await listing(page, () => null);
  await expect(page.getByRole('heading', { name: 'Sale profile unavailable' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Get buyer PDF', exact: true })).toHaveCount(0);
});
test('artwork failure refuses visibly without download or seller notification and retries', async ({ page }) => {
  let offline = true;
  await page.route('**/brand/xbar-*.png', async (route) => {
    if (offline) await route.abort();
    else await route.continue();
  });
  const calls = await listing(page);
  await chooseDownload(page);
  const downloads: string[] = [];
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The buyer PDF could not be prepared' })).toBeVisible();
  expect(downloads).toEqual([]);
  expect(calls.inquiries()).toBe(0);
  await expect(page.getByRole('button', { name: 'Download PDF', exact: true })).toBeEnabled();
  offline = false;
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download PDF', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  await expect.poll(calls.inquiries).toBe(1);
});
