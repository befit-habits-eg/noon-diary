/* مذكرات نون — خدمة الأوفلاين. كل الملفات محلية، مفيش أي طلب برة. */

const CACHE = 'noon-diary-v14';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './fonts/amiri-400-ar.woff2',
  './fonts/amiri-400-lat.woff2',
  './fonts/amiri-700-ar.woff2',
  './fonts/amiri-700-lat.woff2',
  './fonts/mirza-700-ar.woff2',
  './fonts/mirza-700-lat.woff2',
  './icons/icon-1024.jpg',
  './icons/icon-60.png'
];

self.addEventListener('install', (event) => {
  /* بنجيب الملفات من الشبكة مش من كاش المتصفح، عشان التحديث يوصل صح */
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(ASSETS.map((u) => fetch(new Request(u, { cache: 'reload' })).then((r) => c.put(u, r)))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        return res;
      }).catch(() => caches.match('./index.html'));
    })
  );
});
