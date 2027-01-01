// Launch only the public web app. This exercises Edge installation separately from MSIX validation.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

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
  const manifestPath = await source.locator('link[rel="manifest"]').getAttribute('href');
  assert.ok(manifestPath);
  const manifestUrl = new URL(manifestPath, source.url()).href;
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
    // Installing can open its own window. Match the launched target instead of
    // assuming that the first page event belongs to PWA.launch.
    const launch = await session.send('PWA.launch', { manifestId });
    const observed = new Map();
    await expect
      .poll(
        async () => {
          for (const candidate of context.pages()) {
            if (candidate.isClosed() || observed.has(candidate)) continue;
            const windowSession = await context.newCDPSession(candidate);
            try {
              const { targetInfo } = await windowSession.send('Target.getTargetInfo');
              observed.set(candidate, targetInfo.targetId);
              console.log('Edge window', targetInfo.type, targetInfo.targetId, new URL(candidate.url()).origin);
            } finally {
              await windowSession.detach();
            }
          }
          return [...observed.values()];
        },
        { timeout: 30000 },
      )
      .toContain(launch.targetId);
    const windowPage = context.pages().find((page) => observed.get(page) === launch.targetId);
    assert.ok(windowPage && !windowPage.isClosed(), 'The PWA launch window closed unexpectedly.');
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
