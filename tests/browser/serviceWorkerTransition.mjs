/* global indexedDB, window */
// The browser globals below are used only inside Playwright evaluate callbacks.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import http from 'node:http';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('../..', import.meta.url));
import { chromium } from 'playwright';
const old = fs.readFileSync(path.join(root, 'tests/fixtures/legacy-service-worker.txt'), 'utf8');
const next = fs.readFileSync(path.join(root, 'public/xbar-service-worker.js'), 'utf8');
assert.equal(
  createHash('sha256').update(old).digest('hex'),
  '1a2c04bce1cfd6a78cc418dfb65ef8c467c65cdeaf810eecd66a6dc57e71c2e7',
);
let version = 1;
const html = `<!doctype html><input id="draft"><script>window.changes=0;const controlled=!!navigator.serviceWorker.controller;navigator.serviceWorker.addEventListener('controllerchange',()=>{window.changes++;if(controlled)location.reload()});navigator.serviceWorker.register('/xbar-service-worker.js');</script>`;
const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/xbar-service-worker.js') {
    res.setHeader('Content-Type', 'application/javascript');
    res.end(version === 1 ? old : next);
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end(html);
  }
});
(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const origin = 'http://127.0.0.1:' + server.address().port;
    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.locator('#draft').fill('unsaved synthetic upload');
    await page.evaluate(async () => {
      localStorage.setItem('synthetic-session', 'retained');
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('synthetic-upload-fixture', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('files');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result,
            tx = db.transaction('files', 'readwrite');
          tx.objectStore('files').put('local-original', 'pending');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      });
    });
    version = 2;
    await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      await r.update();
    });
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()).waiting);
    assert.equal(await page.locator('#draft').inputValue(), 'unsaved synthetic upload');
    assert.equal(await page.evaluate(() => window.changes), 0);
    await page.close();
    const fresh = await context.newPage();
    await fresh.goto(origin);
    await fresh.waitForFunction(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return r?.active && !r.waiting && !!navigator.serviceWorker.controller;
    });
    assert.equal(await fresh.evaluate(() => localStorage.getItem('synthetic-session')), 'retained');
    const saved = await fresh.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('synthetic-upload-fixture', 1);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result,
              tx = db.transaction('files');
            const get = tx.objectStore('files').get('pending');
            get.onsuccess = () => resolve(get.result);
            tx.oncomplete = () => db.close();
          };
        }),
    );
    assert.equal(saved, 'local-original');
    console.log(
      JSON.stringify(
        {
          result: 'PASS',
          oldWorkerSha256: createHash('sha256').update(old).digest('hex'),
          newWorkerSha256: createHash('sha256').update(next).digest('hex'),
          waitingPreservesUnsavedForm: true,
          oldReloadListenerNotTriggered: true,
          sameContextLocalStorageAndIndexedDBRetained: true,
          boundary:
            'real Chromium service workers; fixture HTML and synthetic storage markers, not full app auth or physical iPhone',
        },
        null,
        2,
      ),
    );
    await context.close();
    // A fresh installation still takes control, without navigating its page.
    const firstVisitContext = await browser.newContext();
    const firstVisit = await firstVisitContext.newPage();
    await firstVisit.goto(origin);
    await firstVisit.locator('#draft').fill('first-visit local original');
    await firstVisit.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    assert.equal(await firstVisit.locator('#draft').inputValue(), 'first-visit local original');
    await firstVisitContext.close();
    console.log('FIRST_VISIT_CONTROL_PASS');
  } finally {
    if (browser) await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
