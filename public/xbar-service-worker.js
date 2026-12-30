const XBAR_RUNTIME_CACHE_PREFIX = 'xbar-runtime-';
const XBAR_CACHE = 'xbar-runtime-v20260713-public-split';
const NETWORK_FIRST_ASSET_PATHS = [
  /^\/assets\//,
  /^\/brand\//,
  /^\/ocr\//,
  /^\/favicon\.svg$/,
  /^\/site\.webmanifest$/,
];

// The first install activates immediately. On updates let existing tabs finish:
// forcing takeover would trigger offlineRuntime's reload during an unsaved edit.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(XBAR_RUNTIME_CACHE_PREFIX) && key !== XBAR_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Only Vite's content-addressed script and stylesheet URLs can recover this way.
// Never match a newer chunk by name or fall back to an HTML app shell.
const BUILD_ASSET = /^\/assets\/[^/]+-[a-zA-Z0-9_-]{8}\.(m?js|css)$/;

async function withAssetCache(operation) {
  try {
    return await operation(await caches.open(XBAR_CACHE));
  } catch {
    // Storage may be disabled or full. Return a miss without losing a live response.
    return undefined;
  }
}

function privateAsset(response) {
  return /\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') || '');
}

function usableAsset(response, request, extension) {
  if (!response || response.status !== 200 || response.redirected || privateAsset(response)) return false;
  if (response.url && response.url !== request.url) return false;
  const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  return extension === 'css' ? mime === 'text/css' : /^(?:application|text)\/(?:javascript|ecmascript)$/.test(mime);
}

async function loadBuildAsset(event, extension) {
  const request = event.request;
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetch(request, { cache: 'no-store' });
      if (response.status < 500 || response.redirected) break;
    } catch (error) {
      if (request.signal.aborted || error?.name === 'AbortError') return Response.error();
    }
  }

  if (response) {
    // A login redirect, denial or other client error must reach the caller unchanged.
    if (response.redirected) return response;
    if (response.status === 200) {
      if (privateAsset(response)) return response;
      if (usableAsset(response, request, extension)) {
        const copy = response.clone();
        event.waitUntil(withAssetCache((cache) => cache.put(request, copy)));
        return response;
      }
    } else if (response.status !== 404 && response.status < 500) return response;
  }

  // Older workers may have saved an HTML error under a chunk URL. Verify on read too.
  const cached = await withAssetCache((cache) => cache.match(request));
  if (usableAsset(cached, request, extension)) return cached;
  return response && !response.ok ? response : Response.error();
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/xbar-service-worker.js') {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  const buildAsset = BUILD_ASSET.exec(url.pathname);
  if (buildAsset) {
    if (request.headers.has('authorization') || request.headers.has('range')) return;
    event.respondWith(loadBuildAsset(event, buildAsset[1]));
    return;
  }

  const shouldUseNetworkFirst = NETWORK_FIRST_ASSET_PATHS.some((pattern) => pattern.test(url.pathname));
  if (!shouldUseNetworkFirst) return;

  event.respondWith(
    fetch(request, { cache: 'no-store' })
      .then((response) => {
        if (!response || response.status !== 200) return response;
        const clone = response.clone();
        caches.open(XBAR_CACHE).then((cache) => cache.put(request, clone));
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        return cached || Response.error();
      }),
  );
});
