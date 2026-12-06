// Service worker: chạy offline tại công trường (cache vỏ app + thư viện CDN sau lần mở đầu).
const VERSION = 'cht-v2.1.0';
const SHELL = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/geometry.js',
  'js/store.js',
  'js/claude.js',
  'js/export-dxf.js',
  'js/export-pdf.js',
  'js/materials.js',
  'js/plan2d.js',
  'js/platform.js',
  'fonts/Roboto-Regular.ttf',
  'fonts/Roboto-Bold.ttf',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png'
];
const CDN = [
  'https://unpkg.com/three@0.169.0/build/three.module.js',
  'https://unpkg.com/three@0.169.0/examples/jsm/controls/OrbitControls.js',
  'https://unpkg.com/three@0.169.0/examples/jsm/renderers/CSS2DRenderer.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(SHELL);
    // Thư viện CDN: cố gắng cache, lỗi mạng không chặn cài đặt
    await Promise.all(CDN.map((u) => cache.add(new Request(u, { mode: 'cors' })).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'api.anthropic.com') return; // không bao giờ cache API
  const isCDN = url.hostname === 'unpkg.com' || url.hostname === 'cdnjs.cloudflare.com';
  if (isCDN) {
    // Thư viện cố định phiên bản: cache trước
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  if (url.origin === self.location.origin) {
    // Mã app: mạng trước để luôn có bản mới, mất mạng thì dùng cache
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('index.html'))));
  }
});
