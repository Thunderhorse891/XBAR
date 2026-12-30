import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { registerOfflineRuntime, resetOfflineRuntime, urlCarriesAuthCallback } from '../src/lib/offlineRuntime.js';

/*
 * A browser with a service worker that can be told to claim the page.
 *
 * `controller` is the whole subject here: the real worker installs with
 * skipWaiting() and activates with clients.claim(), so it fires
 * 'controllerchange' on a page that had NO controller as readily as on one
 * taking an update. Only the rig can tell those two apart, so it models them
 * separately rather than firing one generic event.
 */
function installBrowser(options: { controller?: boolean; href?: string; now?: number } = {}) {
  const listeners: Array<() => void> = [];
  const reloads: string[] = [];
  const location = {
    href: options.href ?? 'https://xbar.test/app/settings',
    reload: () => reloads.push(location.href),
  };
  const serviceWorker = {
    controller: options.controller ? {} : null,
    addEventListener: (type: string, handler: () => void) => {
      if (type === 'controllerchange') listeners.push(handler);
    },
    register: async () => ({ active: {}, waiting: null, installing: null, update: async () => {} }),
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker, onLine: true } });
  // A clock the test drives, so an exemption measured in minutes can be
  // exercised without waiting for them.
  let nowMs = options.now ?? 0;
  resetOfflineRuntime({ now: () => nowMs });
  return {
    reloads,
    location,
    advance: (ms: number) => {
      nowMs += ms;
    },
    // What clients.claim() does to an open page: a worker becomes the
    // controller, and only then is the event dispatched.
    claim: () => {
      serviceWorker.controller = {};
      for (const handler of [...listeners]) handler();
    },
  };
}

function uninstallBrowser() {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: undefined });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });
  resetOfflineRuntime();
}

test('a first claim does not reload the page', async () => {
  const browser = installBrowser({ controller: false });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    browser.claim();
    assert.deepEqual(
      browser.reloads,
      [],
      'the page had no controller, so the worker that just claimed it cannot be serving anything staler than what already loaded',
    );
  } finally {
    uninstallBrowser();
  }
});

test('a worker replacing an earlier one still reloads the page', async () => {
  const browser = installBrowser({ controller: true });
  try {
    await registerOfflineRuntime();
    browser.claim();
    assert.deepEqual(
      browser.reloads,
      ['https://xbar.test/app/settings'],
      'this page is running assets the new worker has replaced; refusing to refresh here would leave a deploy half-applied',
    );
  } finally {
    uninstallBrowser();
  }
});

test('an update does not reload a page still holding a recovery link', async () => {
  const href = 'https://xbar.test/app/reset-password#access_token=token-abc&refresh_token=r&type=recovery';
  const browser = installBrowser({ controller: true, href });
  try {
    await registerOfflineRuntime();
    browser.claim();
    assert.deepEqual(
      browser.reloads,
      [],
      'auth-js clears the fragment before the session is stored, so a reload here can leave the token in neither place and burn a one-time link',
    );
  } finally {
    uninstallBrowser();
  }
});

test('clearing the callback URL does not authorize a reload before session persistence', async () => {
  const browser = installBrowser({ controller: true, href: 'https://xbar.test/app/reset-password#access_token=a' });
  try {
    await registerOfflineRuntime();
    browser.claim();
    assert.deepEqual(browser.reloads, []);
    // What `window.location.hash = ''` leaves behind: a bare '#', no params.
    browser.location.href = 'https://xbar.test/app/reset-password#';
    browser.claim();
    assert.deepEqual(browser.reloads, [], 'a cleared URL is not proof that the session was persisted');
  } finally {
    uninstallBrowser();
  }
});

test('an update does not reload a page still carrying an unread failure reason', async () => {
  /*
   * The full path, not just the recogniser: an earlier worker controls this
   * page, a new one takes over, and the URL is the one that actually exists at
   * registration -- `main.tsx` has already rewritten `#error=...` into
   * `?authError=...` by then.
   *
   * Nothing is at risk of being burned here; a rejected callback holds no
   * credential. What is at risk is the explanation. The screen reads the reason
   * and removes it from the URL, so a reload landing after that returns an
   * ordinary sign-in form with no account of why the link did not work, and
   * nothing left anywhere to rebuild one from.
   */
  for (const href of [
    'https://xbar.test/app/login?authError=otp_expired',
    'https://xbar.test/app/#/login?authError=otp_expired',
  ]) {
    const browser = installBrowser({ controller: true, href });
    try {
      await registerOfflineRuntime();
      browser.claim();
      assert.deepEqual(browser.reloads, [], `a takeover reload must not erase the only record of the failure: ${href}`);
    } finally {
      uninstallBrowser();
    }
  }
});

test('repeated claims reload at most once', async () => {
  const browser = installBrowser({ controller: true });
  try {
    await registerOfflineRuntime();
    browser.claim();
    browser.claim();
    browser.claim();
    assert.equal(browser.reloads.length, 1, 'a queued refresh must not be re-queued into a reload loop');
  } finally {
    uninstallBrowser();
  }
});

test('an auth callback is recognised in both flows and nowhere else', () => {
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/reset-password#access_token=a&refresh_token=b'), true);
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/login#error=access_denied&error_code=otp_expired'), true);
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/login?code=pkce-code'), true);
  // Cleared by auth-js: a bare '#' with nothing in it.
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/reset-password#'), false);
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/horses/abc#notes'), false);
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/settings'), false);
});

test('a rejected callback is recognised in the shape it actually has at registration', () => {
  /*
   * The three above are what SUPABASE sends, which is not what is in the URL
   * when the worker is registered. `main.tsx` rewrites `#error=...` into a
   * readable `authError` at module scope and calls `registerOfflineRuntime()`
   * afterwards, so by then the fragment those match is already gone -- and a
   * worker takeover reload lands after the screen has consumed and removed the
   * reason, leaving an ordinary sign-in form with nothing to explain it.
   */
  // Browser router: the path stays where Supabase sent them, the reason moves
  // into the query.
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/login?authError=otp_expired'), true);
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/reset-password?authError=access_denied'), true);
  // Hash router: the fragment is the route, so the reason is in a query string
  // of its own INSIDE the hash.
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/#/login?authError=otp_expired'), true);
  // Still nothing to protect on an ordinary page that merely has a query or a
  // hash route of its own.
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/horses?sort=name'), false);
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/#/login'), false);
  assert.equal(urlCarriesAuthCallback('https://xbar.test/app/#/horses?sort=name'), false);
});

/*
 * Both exemptions below were unbounded: set once, true for the document's
 * lifetime. Each one correctly skipped the reload it was written for, and then
 * skipped every genuine deployment takeover afterwards -- leaving the tab on
 * the runtime it booted with while the new deployment removed the chunks its
 * lazy routes were still going to request.
 */
test('a tab that started uncontrolled still reloads for a LATER deployment', async () => {
  const browser = installBrowser({ controller: false });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    browser.claim();
    assert.deepEqual(browser.reloads, [], 'precondition: the first claim is not a reason to reload');
    // A new deployment activates and claims the page again, minutes later.
    browser.advance(10 * 60_000);
    browser.claim();
    assert.deepEqual(
      browser.reloads,
      ['https://xbar.test/app/settings'],
      'the page is controlled now, so a takeover after it is a genuinely newer runtime',
    );
  } finally {
    uninstallBrowser();
  }
});

test('a tab that began on an auth callback stays exempt while the credential could still be in flight', async () => {
  const browser = installBrowser({
    controller: true,
    href: 'https://xbar.test/app/login#access_token=abc&refresh_token=def',
  });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    // auth-js has cleared the fragment but may not have stored the session yet.
    browser.location.href = 'https://xbar.test/app/login';
    browser.advance(5_000);
    browser.claim();
    assert.deepEqual(browser.reloads, [], 'a reload here destroys a one-time credential with nothing left to retry');
  } finally {
    uninstallBrowser();
  }
});

test('that exemption ends, so a later deployment is not swallowed by it', async () => {
  const browser = installBrowser({
    controller: true,
    href: 'https://xbar.test/app/login#access_token=abc&refresh_token=def',
  });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    browser.location.href = 'https://xbar.test/app/horses';
    browser.advance(10 * 60_000);
    browser.claim();
    assert.deepEqual(
      browser.reloads,
      ['https://xbar.test/app/horses'],
      'ten minutes later there is no credential in flight, only a stale runtime',
    );
  } finally {
    uninstallBrowser();
  }
});

test('a URL still carrying the callback is exempt however long it has been', async () => {
  const href = 'https://xbar.test/app/login#access_token=abc&refresh_token=def';
  const browser = installBrowser({ controller: true, href });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    browser.advance(10 * 60_000);
    browser.claim();
    assert.deepEqual(
      browser.reloads,
      [],
      'the credential is in the URL right now, so elapsed time is not what decides this',
    );
  } finally {
    uninstallBrowser();
  }
});

// Execute the shipped worker, including its fetch listener. The synthetic origin
// and in-memory Cache API keep both the network and customer storage out of scope.
const workerSource = readFileSync('public/xbar-service-worker.js', 'utf8');
const chunkUrl = 'https://xbar.test/assets/Reports-Dy9_r3Aj.js';
const script = () =>
  new Response('export default 42', { headers: { 'content-type': 'text/javascript; charset=UTF-8' } });
const offline = new TypeError('No connection');

function installWorker(cacheUnavailable = false) {
  type WorkerEvent = {
    request: Request;
    respondWith: (response: Promise<Response>) => void;
    waitUntil: (pending: Promise<unknown>) => void;
  };
  const handlers = new Map<string, (event: WorkerEvent) => void>();
  const entries = new Map<string, Response>();
  const match = async (request: Request) => entries.get(request.url)?.clone();
  const cache = {
    match,
    put: async (request: Request, response: Response) => entries.set(request.url, response),
  };
  let forced = false;
  let claimed = false;
  const calls: string[] = [];
  const responses: (Response | Error)[] = [];
  runInNewContext(workerSource, {
    URL,
    Response,
    self: {
      location: new URL('https://xbar.test/'),
      addEventListener: handlers.set.bind(handlers),
      skipWaiting: async () => (forced = true),
      clients: { claim: async () => (claimed = true) },
    },
    caches: {
      match,
      open: () => {
        if (cacheUnavailable) throw new Error('Cache storage disabled');
        return Promise.resolve(cache);
      },
      keys: async () => [],
    },
    fetch: async (request: Request) => {
      calls.push(request.url);
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response ?? new Response('unexpected request', { status: 418 });
    },
  });
  async function dispatch(type: string, request = new Request(chunkUrl)) {
    const writes: Promise<unknown>[] = [];
    let result: Promise<Response> | undefined;
    handlers.get(type)?.({
      request,
      respondWith: (promise) => (result = promise),
      waitUntil: (promise) => writes.push(promise),
    });
    const response = await result;
    await Promise.all(writes);
    return response;
  }
  return { calls, entries, responses, dispatch, forced: () => forced, claimed: () => claimed };
}

test('first activation claims the page but an update waits for existing clients to close', async () => {
  const worker = installWorker();
  await worker.dispatch('install');
  assert.equal(worker.forced(), false);
  await worker.dispatch('activate');
  assert.equal(worker.claimed(), true);
});

test('cold fingerprinted modules and styles retry a transient failure once and cache the valid response', async () => {
  for (const [url, mime] of [
    [chunkUrl, 'application/javascript'],
    [chunkUrl.replace('.js', '.css'), 'text/css'],
  ]) {
    for (const failure of [offline, new Response(null, { status: 503 })]) {
      const worker = installWorker();
      worker.responses.push(failure, new Response('valid', { headers: { 'content-type': mime } }));
      const result = await worker.dispatch('fetch', new Request(url));
      assert.equal(await result?.text(), 'valid');
      assert.deepEqual(worker.calls, [url, url]);
      assert.equal(await worker.entries.get(url)?.text(), 'valid');
    }
  }
});

test('an exact cached chunk survives a stale deployment, HTML fallback and transient outages', async () => {
  const worker = installWorker();
  worker.responses.push(script());
  await worker.dispatch('fetch');
  for (const outage of [
    [new Response(null, { status: 404 })],
    [new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    [offline, offline],
    [new Response(null, { status: 502 }), new Response(null, { status: 503 })],
  ]) {
    worker.responses.push(...outage);
    const response = await worker.dispatch('fetch');
    assert.equal(await response?.text(), 'export default 42');
    assert.equal(await worker.entries.get(chunkUrl)?.clone().text(), 'export default 42');
  }
  assert.equal(worker.calls.length, 7);
});

test('an HTML fallback cannot become a module, even if the previous worker cached it', async () => {
  const worker = installWorker();
  const html = new Response('<html>not a script</html>', { headers: { 'content-type': 'text/html' } });
  worker.responses.push(html.clone());
  assert.equal((await worker.dispatch('fetch'))?.ok, false);
  assert.equal(worker.entries.has(chunkUrl), false);
  worker.entries.set(chunkUrl, html);
  worker.entries.set(chunkUrl.replace('Dy9_r3Aj', 'UT8Kf3A4'), script());
  worker.responses.push(offline, offline);
  assert.equal((await worker.dispatch('fetch'))?.ok, false);
  assert.equal(worker.calls.length, 3);
});

test('a cached module cannot conceal access denials or substitute for a different fingerprint', async () => {
  const worker = installWorker();
  worker.entries.set(chunkUrl, script());
  for (const status of [401, 403, 429]) {
    worker.responses.push(new Response(null, { status }));
    assert.equal((await worker.dispatch('fetch'))?.status, status);
  }
  assert.equal(worker.calls.length, 3);
  worker.responses.push(offline, offline);
  assert.equal((await worker.dispatch('fetch', new Request(chunkUrl.replace('Dy9_r3Aj', 'UT8Kf3A4'))))?.ok, false);
});

test('a failing Cache API cannot block a valid import or manufacture a successful fallback', async () => {
  const worker = installWorker(true);
  worker.responses.push(script(), offline, offline);
  assert.equal(await (await worker.dispatch('fetch'))?.text(), 'export default 42');
  assert.equal((await worker.dispatch('fetch'))?.ok, false);
  assert.deepEqual(worker.calls, [chunkUrl, chunkUrl, chunkUrl]);
});

test('a failed retry that reaches a login or denial is never concealed by the cache', async () => {
  const worker = installWorker();
  const good = script();
  worker.entries.set(chunkUrl, good);
  const login = new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } });
  Object.defineProperty(login, 'redirected', { value: true });
  const denied = new Response(null, { status: 403 });
  worker.responses.push(offline, denied, offline, login);
  assert.equal(await worker.dispatch('fetch'), denied);
  assert.equal(await worker.dispatch('fetch'), login);
  assert.equal(worker.entries.get(chunkUrl), good);
});

test('the asset recovery path ignores external resources, mutations, records and auth callbacks', async () => {
  const worker = installWorker();
  for (const request of [
    new Request(chunkUrl.replace('xbar.test', 'other.test')),
    new Request(chunkUrl, { method: 'POST' }),
    new Request(chunkUrl, { headers: { Authorization: 'Bearer test' } }),
    new Request(chunkUrl, { headers: { Range: 'bytes=0-99' } }),
    new Request('https://xbar.test/api/records'),
    new Request('https://xbar.test/app/login?code=test'),
  ]) {
    assert.equal(await worker.dispatch('fetch', request), undefined);
  }
  const nav = new Request('https://xbar.test/app/reset-password?code=test');
  Object.defineProperty(nav, 'mode', { value: 'navigate' });
  worker.responses.push(new Response(null, { status: 503 }));
  assert.equal((await worker.dispatch('fetch', nav))?.status, 503);
  assert.deepEqual(worker.calls, [nav.url]);
  assert.equal(worker.entries.size, 0);
});
