const CACHE_NAME = 'audoc-portal-v6.8.5';
const OTA_CACHE_NAME = 'audoc-portal-ota-v1';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './favicon.png',
  './logo-mark.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== OTA_CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  // version.json is always fetched live from network without caching
  if (url.pathname.endsWith('/version.json')) {
    e.respondWith(fetch(e.request, { cache: 'no-store' }));
    return;
  }

  const bypassOta = url.searchParams.get('no_ota') === '1';
  const isPortalRoot =
    url.pathname === '/' ||
    url.pathname.endsWith('/AudocPortal') ||
    url.pathname.endsWith('/AudocPortal/') ||
    url.pathname.endsWith('/index.html');
  const isClientPage = url.pathname.endsWith('/client.html');

  // Layer 1: Serve verified Google Drive OTA HTML natively when available
  if (!bypassOta && (isPortalRoot || isClientPage)) {
    const otaKey = isClientPage ? './client.html' : './index.html';
    e.respondWith((async () => {
      try {
        const otaCache = await caches.open(OTA_CACHE_NAME);
        const otaRes = await otaCache.match(otaKey);
        if (otaRes) {
          return otaRes;
        }
      } catch (err) {}
      try {
        const netRes = await fetch(e.request, { cache: 'no-store' });
        if (netRes && netRes.status === 200) {
          const clone = netRes.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, clone)).catch(() => {});
        }
        return netRes;
      } catch (err) {
        const cached = await caches.match(e.request);
        if (cached) return cached;
        throw err;
      }
    })());
    return;
  }

  // Network-first with no-store for all other same-origin assets
  e.respondWith(
    fetch(e.request, { cache: 'no-store' })
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
