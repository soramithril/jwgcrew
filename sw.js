// JWG Crew service worker: keeps the app shell on the phone so it opens fast.
// Only the files below are handled. Everything else (Supabase RPCs, /admin/) goes straight to the network.
// Shell files come from the network first (checked fresh, past the browser's own cache), and from the phone's copy only when
// there's no signal. So an update shows up the next time the app loads, not two opens later.
const CACHE = 'jwgcrew-v27';
const SHELL = [
  './', 'index.html', 'crew.css', 'look3d.css', 'scene.css', 'crew.js', 'scene.js', 'route.js', 'roads.json', 'config.js', 'manifest.webmanifest',
  'art/yard.svg', 'art/plow.svg', 'art/salt.svg', 'art/tractor.svg', 'art/clock.svg', 'art/calendar.svg', 'art/pin.svg', 'art/check.svg', 'art/snow.svg', 'art/bin.svg',
  'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'fellows/shop.webp', 'fellows/gauge.webp', 'fellows/wheel.webp', 'fellows/pin.webp', 'fellows/envelope-list.webp',
  'fellows/envelope-wave.webp', 'fellows/computer.webp', 'fellows/sticker.webp', 'fellows/yard-gate.webp',
  'fellows/bay-door.webp', 'fellows/clock-checks-watch.webp', 'fellows/jwg-truck.webp', 'fellows/snowball.webp', 'fellows/salt.webp',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js',
].map(p => new URL(p, self.registration.scope).href);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = e.request.url.split('#')[0].split('?')[0];
  if (e.request.method !== 'GET' || !SHELL.includes(url)) return;
  // Weak signal: after 4 seconds of waiting, open from the phone's copy instead of hanging. The fresh copy is still saved when it lands.
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(url);
    const fresh = fetch(url, { cache: 'no-cache' }).then(r => { if (r.ok) { c.put(url, r.clone()); return r; } return hit || r; });
    if (!hit) return fresh;
    return Promise.race([fresh, new Promise(ok => setTimeout(() => ok(hit), 4000))]).catch(() => hit);
  }));
});

// Reminders from tc-sync: the push data is {title, body, url}.
self.addEventListener('push', e => {
  if (!e.data) return;
  const d = e.data.json();
  e.waitUntil(self.registration.showNotification(d.title, { body: d.body, icon: 'icons/icon-192.png', data: { url: d.url } }));
});

// Tap on a reminder: bring the open app forward, or open it.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const scope = self.registration.scope;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const app = list.find(c => c.url.startsWith(scope) && !/\/admin\//.test(c.url));
    return app ? app.focus() : clients.openWindow(new URL(e.notification.data.url || './', scope).href);
  }));
});
