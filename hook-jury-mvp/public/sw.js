// Hook Jury service worker.
// Caches ONLY the public app shell. It never caches API responses, results,
// authenticated data or videos: those requests are not intercepted at all.
const VERSION = 'hj-shell-v4';
const SHELL = [
  '/', '/app', '/privacy', '/terms', '/offline',
  '/css/app.css', '/js/common.js', '/js/app.js', '/js/landing.js', '/js/vote.js',
  '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png',
];
const SHELL_SET = new Set(SHELL);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // signed storage URLs etc.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) return; // private: never touch
  if (req.headers.has('range')) return;

  if (req.mode === 'navigate') {
    // Network first so pages are always fresh; fall back to the cached shell offline.
    event.respondWith(fetch(req).catch(async () => {
      const cache = await caches.open(VERSION);
      return (SHELL_SET.has(url.pathname) && await cache.match(url.pathname)) || cache.match('/offline');
    }));
    return;
  }

  if (SHELL_SET.has(url.pathname)) {
    // Stale-while-revalidate for static shell assets only.
    event.respondWith(caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(url.pathname);
      const network = fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') cache.put(url.pathname, res.clone());
        return res;
      }).catch(() => cached);
      return cached || network;
    }));
  }
});
