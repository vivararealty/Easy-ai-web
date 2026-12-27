/* Easy AI offline support: keeps the app's own files so it opens without internet. */
const VERSION = '20261227220900';
const FILES = ["./", "app.css", "app.js", "config.js", "fonts/caveat-latin-600-normal.woff2", "fonts/courier-prime-latin-400-normal.woff2", "fonts/courier-prime-latin-700-normal.woff2", "fonts/figtree-latin-400-normal.woff2", "fonts/figtree-latin-500-normal.woff2", "fonts/figtree-latin-700-normal.woff2", "fonts/figtree-latin-800-normal.woff2", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-192.png", "icons/maskable-512.png", "index.html", "lib/firebase-app-compat.js", "lib/firebase-auth-compat.js", "lib/firebase-firestore-compat.js", "logo-mark.png", "manifest.webmanifest", "sounds/chime_bright_steps.ogg", "sounds/chime_cabin.ogg", "sounds/chime_dusk.ogg", "sounds/chime_leather.ogg", "sounds/chime_morning_dew.ogg", "sounds/chime_singing_bowl.ogg", "sounds/chime_soft_glass.ogg", "sounds/chime_sparkle.ogg", "sounds/chime_velvet.ogg", "sounds/ring_lagoon.ogg", "sounds/ring_lift.ogg", "sounds/ring_sunrise.ogg", "sounds/ring_velvet.ogg", "sounds/ring_zen.ogg", "sync.js", "webnative.js"];
const CACHE = 'easyai-' + VERSION;
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('easyai-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()).then(() => self.clients.matchAll({ type: 'window' }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'update', version: VERSION })))));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // Claude and sync always go to the internet
  const root = new URL('./', self.registration.scope).pathname;
  if (/\.apk$|version\.json$/.test(url.pathname) || url.pathname.startsWith(root + 'get/')) return; // the phone download page and file
  // the page itself: newest when online, saved copy when offline
  if (req.mode === 'navigate') {
    if (url.pathname !== root && url.pathname !== root + 'index.html') return;
    e.respondWith(fetch(req).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put('./', c)); return r; }).catch(() => caches.match('./').then((r) => r || caches.match('index.html'))));
    return;
  }
  // network-first for app files so updates land immediately; cache as fallback for offline
  e.respondWith(fetch(req).then((r) => {
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(req, c)); }
    return r;
  }).catch(() => caches.match(req, { ignoreSearch: true })));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => cs.length ? cs[0].focus() : self.clients.openWindow('./')));
});
