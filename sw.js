// JWG Crew service worker: keeps the app shell on the phone so it opens fast.
// Only the files below are handled. Everything else (Supabase RPCs, fonts, /practice/, /admin/) goes straight to the network.
// Shell files are served from the cache and refreshed in the background, so a new version shows up on the next open.
const CACHE = 'jwgcrew-v1';
const SHELL = [
  './', 'index.html', 'crew.css', 'crew.js', 'config.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'fellows/shop.webp', 'fellows/gauge.webp', 'fellows/wheel.webp', 'fellows/pin.webp', 'fellows/envelope-list.webp',
  'fellows/envelope-wave.webp', 'fellows/computer.webp', 'fellows/sticker.webp', 'fellows/yard-gate.webp',
  'fellows/bay-door.webp', 'fellows/clock-checks-watch.webp',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js',
].map(p => new URL(p, self.registration.scope).href);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = e.request.url.split('#')[0].split('?')[0];
  if (e.request.method !== 'GET' || !SHELL.includes(url)) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(url);
    const fresh = fetch(e.request).then(r => { if (r.ok) c.put(url, r.clone()); return r; });
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return fresh;
  }));
});
