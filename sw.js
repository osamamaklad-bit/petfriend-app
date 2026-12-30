// One service worker for all three tools: makes the app installable and lets the screens open offline.
// Bump CACHE when you release, so phones drop old copies.
const CACHE = 'petfriend-v137';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './pfop-icon-192.png', './pfop-icon-512.png', './pfop-maskable-512-v2.png', './config.js', './i18n.js', './access.js', './settings.js', './labels.js', './fonts/Cairo-Bold.ttf',
  './pos/index.html', './orders/index.html', './orders/noon-prices.js', './orders/market.js', './orders/supplies.js', './picklist/index.html', './shipments/index.html', './today/index.html', './tasks/index.html', './customers/index.html', './customers/slip.js', './tracking/index.html', './tracking/status.js', './today/order.js',
  './vendor/html5-qrcode.min.js', './vendor/jspdf.umd.min.js'   // libraries shipped with the app, never from another site
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never stores old copies
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return; // API calls (POST to Apps Script) always go to the network
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // The libraries (vendor/) and the font never change between releases (a new version gets a new CACHE name):
  // read them from the phone at once, without asking GitHub first, so the camera and labels open faster.
  if (/\/(vendor|fonts)\//.test(url.pathname)) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  // Fast open (owner, 2026-11-30): our own files come straight from the copy saved on the phone, and are checked
  // with the server in the background (the next open gets the newer copy). A release changes CACHE above: the new
  // service worker saves the whole new version first, then takes over, and the main page shows "A new version is
  // ready" (index.html). Files not saved yet come from the network. The page address may carry ?only=check: the
  // saved Orders page is the same file.
  const fresh = fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  });
  e.respondWith(
    caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true })).then((hit) => {
      if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
      return fresh.catch(() => caches.match(req, { ignoreSearch: true }));
    })
  );
});
