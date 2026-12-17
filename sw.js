// Service worker: keeps the app's own files available offline. It never caches anything from GitHub's API,
// so task data is never stored here (task data lives only in the app's encrypted IndexedDB cache).
// Bump VERSION whenever any app file changes, so devices pick up the new version.
const VERSION = 'zuhanden-v1.0.0';
const FILES = ['./', 'index.html', 'app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/util.js', 'js/model.js', 'js/crypto.js', 'js/storage-github.js', 'js/localdb.js', 'js/sync.js', 'js/csv.js', 'js/qr.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // GitHub API and anything else: straight to the network
  if (url.pathname.includes('/tests/')) return;
  // Cache first for speed and offline use; a new VERSION brings new files.
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
