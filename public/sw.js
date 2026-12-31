/* Mustard Workspace service worker (notionprd.md §9.3 PWA). Hand-written, no build step.
 *
 * Registered only in production builds, with scope /w/ (components/workspace/pwa).
 *  - Static assets (/_next/static, fonts, icons): cache-first. They're content-hashed or
 *    versioned, so a cached copy is never stale.
 *  - Page navigations under /w/: network-first, never cached. When the network fails, the
 *    browser is redirected to /w/offline, which shows the signed-in person's saved copies
 *    (IndexedDB, keyed by uid) with an "Offline — showing saved copy" banner.
 *  - API routes, auth, RSC payloads and anything with an Authorization header: never
 *    touched, never cached. User data is never put in Cache Storage.
 */
const VERSION = 'v1';
const STATIC_CACHE = `mustard-static-${VERSION}`;
const SHELL_CACHE = `mustard-shell-${VERSION}`;
const OFFLINE_URL = '/w/offline';
const MAX_STATIC_ENTRIES = 400;
const STATIC_PATHS = [/^\/_next\/static\//, /^\/icon-\d+\.png$/, /^\/apple-icon\.png$/, /^\/icon\.svg$/, /^\/brand\//, /^\/manifest\.webmanifest$/];

/** Cache the offline page and the assets it needs to start without a network. */
async function cacheOfflineShell() {
  const res = await fetch(OFFLINE_URL, { cache: 'reload', credentials: 'same-origin' });
  if (!res.ok || res.redirected || res.type !== 'basic') return;
  const html = await res.clone().text();
  const shell = await caches.open(SHELL_CACHE);
  await shell.put(OFFLINE_URL, res);
  const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) || [])];
  const stat = await caches.open(STATIC_CACHE);
  await Promise.all(
    assets.map(async (url) => {
      if (await stat.match(url)) return;
      const r = await fetch(url).catch(() => null);
      if (r && r.ok) await stat.put(url, r);
    })
  );
}

async function trimStatic() {
  const cache = await caches.open(STATIC_CACHE);
  const keys = await cache.keys();
  // Oldest first (insertion order): drop the excess.
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_STATIC_ENTRIES)).map((k) => cache.delete(k)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(cacheOfflineShell().catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([STATIC_CACHE, SHELL_CACHE]);
      for (const name of await caches.keys()) if (name.startsWith('mustard-') && !keep.has(name)) await caches.delete(name);
      await self.clients.claim();
    })()
  );
});

// The page asks for a refresh after each deploy-visible load, so the offline page matches
// the current build.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'refresh-offline-shell') {
    event.waitUntil(cacheOfflineShell().then(trimStatic).catch(() => undefined));
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__/')) return;
  if (req.headers.has('Authorization')) return;

  if (STATIC_PATHS.some((re) => re.test(url.pathname))) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => undefined);
        return res;
      })()
    );
    return;
  }

  if (req.mode !== 'navigate' || !url.pathname.startsWith('/w/')) return;

  if (url.pathname === OFFLINE_URL) {
    event.respondWith(
      fetch(req).catch(async () => (await caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE })) || Response.error())
    );
    return;
  }

  // Network-first, never cached: online people always get the live app.
  event.respondWith(
    fetch(req).catch(async () => {
      const shell = await caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE });
      if (!shell) return Response.error();
      const m = /^\/w\/[^/]+\/p\/([A-Za-z0-9_-]+)/.exec(url.pathname);
      return Response.redirect(m ? `${OFFLINE_URL}?page=${encodeURIComponent(m[1])}` : OFFLINE_URL, 302);
    })
  );
});
