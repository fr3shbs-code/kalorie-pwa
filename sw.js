/**
 * App-Shell Service Worker.
 *
 * Caching policy (strictly respects iOS Safari memory & CacheStorage limits):
 *  - Precaches App Shell + /wasm/zxing_reader.wasm + /catalog/catalog-manifest.json
 *    + /catalog/culinary-reference.json ONLY.
 *  - NEVER caches /catalog/search/*, /catalog/details/*, /catalog/ean/* in CacheStorage
 *    (those shards are managed by IndexedDB with explicit 80 MB LRU eviction).
 *  - NetworkOnly for Google Identity Services, Google Drive API, and OpenFoodFacts live API.
 */
const CACHE_NAME = 'kalorie-shell-v2';
const BASE = new URL('./', self.registration.scope).pathname;
const PRECACHE_URLS = [
  BASE,
  `${BASE}index.html`,
  `${BASE}manifest.json`,
  `${BASE}wasm/zxing_reader.wasm`,
  `${BASE}catalog/catalog-manifest.json`,
  `${BASE}catalog/culinary-reference.json`,
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // NetworkOnly for external auth/cloud/API hosts
  if (
    url.hostname.endsWith('googleapis.com') ||
    url.hostname.endsWith('google.com') ||
    url.hostname.endsWith('openfoodfacts.org')
  ) {
    return;
  }

  // Never put catalog shards into CacheStorage (IndexedDB LRU handles them)
  if (
    url.pathname.startsWith(`${BASE}catalog/search/`) ||
    url.pathname.startsWith(`${BASE}catalog/details/`) ||
    url.pathname.startsWith(`${BASE}catalog/ean/`)
  ) {
    return;
  }

  // Same-origin App Shell / static assets: cache-first with background refresh
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const net = fetch(req)
          .then((res) => {
            if (res.ok && res.type === 'basic') {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);
        return cached || net;
      }),
    );
  }
});
