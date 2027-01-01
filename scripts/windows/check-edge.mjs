// Launch only the public web app. This exercises Edge installation separately from MSIX validation.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

assert.equal(process.platform, 'win32', 'Use a disposable Windows account with stable Microsoft Edge installed.');
const appUrl = 'https://xbar-horse-management-app.vercel.app/app';
const { origin } = new URL(appUrl);
const output = process.argv[2] ?? 'test-results/windows-pwa';
const context = await chromium.launchPersistentContext('', { channel: 'msedge', headless: false, viewport: null });
try {
  const browser = context.browser();
  console.log('Microsoft Edge', browser.version());
  const session = await browser.newBrowserCDPSession();
  const source = await context.newPage();
  const response = await source.goto(appUrl, { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200);
  assert.equal(new URL(source.url()).origin, origin);
  const manifestUrl = await source.locator('link[rel="manifest"]').evaluate((element) => element.href);
  assert.equal(manifestUrl, origin + '/site.webmanifest');
  const result = await context.request.get(manifestUrl, { maxRedirects: 0 });
  assert.equal(result.status(), 200);
  const manifest = await result.json();
  assert.equal(manifest.short_name, 'XBAR');
  assert.equal(manifest.display, 'standalone');
  assert.equal(new URL(manifest.start_url, manifestUrl).href, appUrl);
  const manifestId = new URL(manifest.id ?? appUrl, appUrl).href;
  assert.equal(new URL(manifestId).origin, origin);
  await source.waitForFunction(() => globalThis.navigator.serviceWorker.controller?.state === 'activated');
  await session.send('PWA.install', { manifestId, installUrlOrBundleUrl: appUrl });
  try {
    await session.send('PWA.getOsAppState', { manifestId });
    const [windowPage, launch] = await Promise.all([
      context.waitForEvent('page', { timeout: 30000 }),
      session.send('PWA.launch', { manifestId }),
    ]);
    const windowSession = await context.newCDPSession(windowPage);
    const { targetInfo } = await windowSession.send('Target.getTargetInfo');
    assert.equal(targetInfo.targetId, launch.targetId);
    await windowPage.getByLabel('Email or User ID').waitFor({ state: 'visible' });
    await windowPage.getByLabel('Password', { exact: true }).waitFor({ state: 'visible' });
    await windowPage.getByRole('button', { name: 'Sign In', exact: true }).waitFor({ state: 'visible' });
    const launchedUrl = new URL(windowPage.url());
    assert.equal(launchedUrl.origin, origin);
    assert.match(launchedUrl.pathname, /^\/app(?:\/login)?\/?$/);
    assert.ok(await windowPage.evaluate(() => globalThis.matchMedia('(display-mode: standalone)').matches));
    await mkdir(output, { recursive: true });
    await windowPage.screenshot({ path: join(output, 'edge-sign-in.png'), animations: 'disabled' });
    console.log('PASS — Edge installed XBAR and launched the standalone sign-in form at', launchedUrl.pathname);
  } finally {
    await session.send('PWA.uninstall', { manifestId });
    console.log('Removed the test PWA from the disposable Edge profile.');
  }
} finally {
  await context.close();
}
