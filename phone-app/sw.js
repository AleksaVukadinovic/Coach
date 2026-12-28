// Keeps the app's own files on the device, so it opens without a connection. __VERSION__ and __FILES__ are
// filled in by build.js; a new build gets a new cache and the old one is dropped.
const CACHE = 'coach-__VERSION__', BASE = '__BASE__', FILES = __FILES__;

addEventListener('install', e => {
  skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(`${BASE}/${f}`, { cache: 'reload' })))));
});
addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('coach-') && key !== CACHE) await caches.delete(key);
    await clients.claim();
  })());
});
addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(`${BASE}/`)) return;
  // Every page is the same file: the app's router reads the address
  const key = e.request.mode === 'navigate' ? `${BASE}/` : url.pathname;
  e.respondWith(caches.open(CACHE).then(async c => (await c.match(key)) || fetch(e.request)));
});
