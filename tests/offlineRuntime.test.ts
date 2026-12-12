import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getOfflineUpdatePending,
  registerOfflineRuntime,
  resetOfflineRuntime,
  subscribeOfflineUpdate,
  urlCarriesAuthCallback,
} from '../src/lib/offlineRuntime.js';

/*
 * A browser with a service worker that can be told to claim the page.
 *
 * `controller` is the whole subject here: the real worker installs with
 * skipWaiting() and activates with clients.claim(), so it fires
 * 'controllerchange' on a page that had NO controller as readily as on one
 * taking an update. Only the rig can tell those two apart, so it models them
 * separately rather than firing one generic event.
 */
function installBrowser(options: { controller?: boolean; href?: string; now?: number; waiting?: boolean } = {}) {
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
    register: async () => ({
      active: {},
      waiting: options.waiting ? {} : null,
      installing: null,
      update: async () => {},
      addEventListener() {},
    }),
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

test('a worker takeover never forces reload over potentially unsaved work', async () => {
  const browser = installBrowser({ controller: true });
  try {
    await registerOfflineRuntime();
    browser.claim();
    assert.deepEqual(browser.reloads, [], 'takeover alone cannot prove that current edits and writes are settled');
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

test('repeated claims never force reload', async () => {
  const browser = installBrowser({ controller: true });
  try {
    await registerOfflineRuntime();
    browser.claim();
    browser.claim();
    browser.claim();
    assert.equal(browser.reloads.length, 0, 'repeated updates cannot force navigation');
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
test('a later takeover defers navigation even after a first uncontrolled claim', async () => {
  const browser = installBrowser({ controller: false });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    browser.claim();
    assert.deepEqual(browser.reloads, [], 'precondition: the first claim is not a reason to reload');
    // A new deployment activates and claims the page again, minutes later.
    browser.advance(10 * 60_000);
    browser.claim();
    assert.deepEqual(browser.reloads, [], 'a later update still cannot establish that drafts and writes are settled');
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

test('elapsed time never authorizes reload after unresolved auth', async () => {
  const browser = installBrowser({
    controller: true,
    href: 'https://xbar.test/app/login#access_token=abc&refresh_token=def',
  });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    browser.location.href = 'https://xbar.test/app/horses';
    browser.advance(10 * 60_000);
    browser.claim();
    assert.deepEqual(browser.reloads, [], 'elapsed time is not proof of persisted auth or settled writes');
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

test('a takeover announces one deferred update without navigation', async () => {
  const browser = installBrowser({ controller: true });
  let notices = 0;
  const unsubscribe = subscribeOfflineUpdate(() => {
    notices += 1;
  });
  try {
    await registerOfflineRuntime();
    browser.claim();
    browser.advance(10 * 60_000);
    browser.claim();
    assert.equal(getOfflineUpdatePending(), true);
    assert.equal(notices, 1);
    assert.deepEqual(browser.reloads, []);
  } finally {
    unsubscribe();
    uninstallBrowser();
  }
});

test('an already waiting update is announced without a takeover or reload', async () => {
  const browser = installBrowser({ controller: true, waiting: true });
  try {
    assert.equal(await registerOfflineRuntime(), 'registered');
    assert.equal(getOfflineUpdatePending(), true);
    assert.deepEqual(browser.reloads, []);
  } finally {
    uninstallBrowser();
  }
});
