/* Service worker: app-schil offline beschikbaar, Scryfall-plaatjes gecachet, API altijd live. */
const VERSION = 'mtg-v3';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'decks.css', 'decks.js', 'sync.js', 'sync-config.js', 'manifest.webmanifest',
const VERSION = 'mtg-v5';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'decks.css', 'decks.js', 'scan.css', 'scan.js', 'import.css', 'import.js', 'filters.css', 'filters.js', 'sync.js', 'sync-config.js', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'https://cdn.jsdelivr.net/npm/mana-font@1.18.0/css/mana.min.css'];
self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== 'mtg-img').map(k => caches.delete(k))))
    .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname === 'api.scryfall.com' || url.hostname.endsWith('.supabase.co')) return; // API's: altijd netwerk
  if (url.hostname === 'cards.scryfall.io') {                                              // plaatjes: cache eerst
    e.respondWith(caches.open('mtg-img').then(async c => (await c.match(e.request)) ||
      fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r; })));
    return;
  }
  e.respondWith(fetch(e.request).then(r => {                                               // schil: netwerk eerst, cache als terugval
    if (r.ok && (url.origin === location.origin || url.hostname.endsWith('jsdelivr.net') || url.hostname.endsWith('gstatic.com') || url.hostname.endsWith('googleapis.com'))) {
      const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy));
    }
    return r;
  }).catch(() => caches.match(e.request).then(m => m || caches.match('index.html'))));
});
