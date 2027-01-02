/**
 * App-Shell Service Worker (v11).
 *
 * Caching policy (iPhone Safari PWA safe):
 *  - Navigation / HTML (index.html, /): NETWORK-FIRST (cache: 'no-cache'), falling back
 *    to cache only when offline — guarantees iPhone PWA always loads fresh deploys.
 *  - Safe update activation: waits for explicit `{ type: 'SKIP_WAITING' }` message so
 *    updates never reload the page mid-entry.
 *  - Hashed static assets (/assets/*), local WASM, manifest & culinary-reference:
 *    cache-first with background refresh.
 *  - NEVER caches /catalog/search/*, /catalog/details/*, /catalog/ean/* in CacheStorage
 *    (those shards are managed by IndexedDB with explicit 80 MB LRU eviction).
 *  - NetworkOnly for Google Identity Services, Google Drive API, and OpenFoodFacts live API.
 */
const CACHE_NAME = 'kalorie-shell-v14';
const BASE = new URL('./', self.registration.scope).pathname;
const PRECACHE_URLS = [
  `${BASE}index.html`,
  `${BASE}manifest.json`,
  `${BASE}wasm/zxing_reader.wasm`,
  `${BASE}catalog/catalog-manifest.json`,
  `${BASE}catalog/culinary-reference.json`,
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined)),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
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
    url.hostname.endsWith('.google.com') ||
    url.hostname === 'google.com' ||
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

  if (url.origin !== self.location.origin) return;

  // NETWORK-FIRST for HTML / navigation so iPhone PWA always receives new deploys immediately
  const isNavigation =
    req.mode === 'navigate' ||
    url.pathname === BASE ||
    url.pathname === `${BASE}index.html`;

  if (isNavigation) {
    let done;
    const keepAlive = new Promise((resolve) => {
      done = resolve;
    });
    event.waitUntil(keepAlive);
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches
              .open(CACHE_NAME)
              .then((c) => c.put(req, copy))
              .catch(() => {})
              .finally(done);
          } else {
            done();
          }
          return res;
        })
        .catch(() =>
          caches
            .match(req)
            .then((c) => c || caches.match(`${BASE}index.html`))
            .then(
              (c) =>
                c ||
                new Response('Brak połączenia z internetem', {
                  status: 503,
                  statusText: 'Service Unavailable',
                  headers: { 'Content-Type': 'text/plain; charset=utf-8' },
                }),
            )
            .finally(done),
        ),
    );
    return;
  }

  // Hashed build assets (/assets/*): strict cache-first (immutable, no background SWR refetch)
  if (url.pathname.startsWith(`${BASE}assets/`)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((res) => {
            if (res.ok && res.type === 'basic') {
              const copy = res.clone();
              caches
                .open(CACHE_NAME)
                .then((c) => c.put(req, copy))
                .catch(() => {});
            }
            return res;
          })
          .catch(
            () =>
              new Response('', {
                status: 503,
                statusText: 'Service Unavailable',
              }),
          );
      }),
    );
    return;
  }

  // Other static files (WASM, manifest, culinary-reference): cache-first with background refresh (SWR)
  let done;
  const keepAlive = new Promise((resolve) => {
    done = resolve;
  });
  event.waitUntil(keepAlive);
  event.respondWith(
    caches.match(req).then((cached) => {
      const net = fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches
              .open(CACHE_NAME)
              .then((c) => c.put(req, copy))
              .catch(() => {})
              .finally(done);
          } else {
            done();
          }
          return res;
        })
        .catch(() => {
          done();
          return (
            cached ||
            new Response('', {
              status: 503,
              statusText: 'Service Unavailable',
            })
          );
        });
      return cached || net;
    }),
  );
});
