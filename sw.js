// Offline cache for Quest Field Capture: network first, cached copy when there is no connection.
const CACHE = 'field-capture-v13';
const ASSETS = ['./', './index.html', './hq.html', './guide.js', './target.js', './track_T7.json', './track_T6-T7-T8.json', './takes.json'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache:'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(all => Promise.all(all.filter(k => k.startsWith('field-capture-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true }).then(r => r || c.match('./'))))
  );
});
