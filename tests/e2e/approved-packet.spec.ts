import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { packetSandbox } from '../api/fixtures/packetSandbox.mjs';

test('T5 + T7 — seller approval, anonymous downloads, immutable copies and independent revocation', async ({
  page,
  browser,
}, testInfo) => {
  const { invoke, workspaceId, secret, replaceDate, firstLink } = packetSandbox();
  // Use the real component and endpoint, with an isolated, synthetic workspace.
  const wire = async (target: Page) => {
    await target.route('**/api/buyer/packet', async (route) => {
      const req = route.request();
      const result = await invoke(req.postDataJSON(), req.headers().authorization);
      const body = Buffer.isBuffer(result.body) ? result.body : JSON.stringify(result.body);
      await route.fulfill({ status: result.status, headers: result.headers, body });
    });
  };
  await wire(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/packet-sandbox', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
    }),
  );
  async function mount(packetId: string) {
    await page.goto('/packet-sandbox');
    await page.evaluate(
      async ({ workspaceId, packetId }) => {
        const moduleAt = (path: string) => import(/* @vite-ignore */ path);
        const refresh = await moduleAt('/@react-refresh');
        refresh.default.injectIntoGlobalHook(window);
        Object.assign(window, {
          $RefreshReg$: () => {},
          $RefreshSig$: () => () => {},
          __vite_plugin_react_preamble_installed__: true,
        });
        const { mountPacket } = await moduleAt('/tests/e2e/fixtures/packet-release.jsx');
        mountPacket(workspaceId, packetId);
      },
      { workspaceId, packetId },
    );
  }
  async function download(target: Page, label: string, name: string) {
    const pending = target.waitForEvent('download');
    await target.getByRole('button', { name: label }).click();
    const file = await pending;
    const path = testInfo.outputPath(name);
    await file.saveAs(path);
    const bytes = await readFile(path);
    expect(bytes.toString('latin1')).not.toContain(secret);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  }
  async function approve(id: string) {
    await mount('packet-' + id);
    await page.getByRole('button', { name: 'Choose what buyers see' }).click();
    const breed = page.getByRole('checkbox', { name: /Breed/ });
    await expect(breed).not.toBeChecked();
    if (id === 'a') await breed.check();
    await page.getByRole('checkbox', { name: /Coggins/ }).check();
    await page.getByRole('button', { name: 'Preview buyer copy' }).click();
    const preview = page.getByRole('article');
    await expect(preview).toBeVisible();
    if (id === 'b') await expect(preview).not.toContainText('Quarter Horse');
    const text = await preview.innerText();
    expect(text).not.toContain(secret);
    if (id === 'a') await download(page, 'Download packet PDF', 'seller-preview.pdf');
    await page.getByRole('button', { name: 'Approve and create link' }).click();
    const url = new URL(await page.getByLabel('Private buyer link', { exact: true }).inputValue());
    expect(url.search).toBe('');
    return { text, url: url.pathname + url.hash };
  }
  const buyer = await browser.newPage({ baseURL: testInfo.project.use.baseURL, viewport: { width: 390, height: 844 } });
  const clean = await browser.newPage({ baseURL: testInfo.project.use.baseURL });
  try {
    await wire(buyer);
    await wire(clean);
    const a = await approve('a');
    replaceDate('2026-12-10');
    await buyer.goto(a.url);
    await expect(buyer.getByRole('article', { name: 'Buyer packet' })).toBeVisible();
    expect(await buyer.getByRole('article').innerText()).toEqual(a.text);
    expect(await buyer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await download(buyer, 'Download packet PDF', 'buyer.pdf');
    await download(buyer, 'Download Coggins summary', 'coggins.pdf');
    await buyer.screenshot({ path: testInfo.outputPath('mobile-buyer.png'), fullPage: true });
    const linkId = firstLink();
    const b = await approve('b');
    await clean.goto(b.url);
    await expect(clean.getByText('Blue Moons', { exact: true })).toBeVisible();
    expect((await invoke({ action: 'revoke', workspaceId, id: linkId }, 'Bearer seller')).status).toBe(200);
    await buyer.getByRole('button', { name: 'Download packet PDF' }).click();
    await expect(buyer.getByRole('alert')).toContainText('unavailable');
    await buyer.getByRole('button', { name: 'Download Coggins summary' }).click();
    await expect(buyer.getByRole('alert')).toContainText('unavailable');
    await buyer.reload();
    await expect(buyer.getByText('Packet unavailable')).toBeVisible();
    await buyer.screenshot({ path: testInfo.outputPath('mobile-revoked.png') });
    await clean.goto(a.url);
    await expect(clean.getByText('Packet unavailable')).toBeVisible();
    await clean.goto(b.url);
    await download(clean, 'Download packet PDF', 'second-horse.pdf');
    await clean.screenshot({ path: testInfo.outputPath('second-horse.png') });
    await page.getByRole('button', { name: 'Revoke link' }).click();
    await expect(page.getByRole('status')).toContainText('Link revoked');
    await clean.reload();
    await expect(clean.getByText('Packet unavailable')).toBeVisible();
  } finally {
    await buyer.close();
    await clean.close();
  }
});
