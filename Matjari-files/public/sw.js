// ===== Matjari Service Worker - العمل بدون إنترنت =====
// غيّر الرقم مع كل إصدار ⇒ يُحذف الكاش القديم عند التفعيل
const CACHE_NAME = 'matjari-2.9.10';
const OFFLINE_ASSETS = [
  './',
  './index.html',
  './assets/index.js',
  './assets/index.css',
  './fonts/Ubuntu Arabic Regular.otf',
  './matjari.png',
  './icon.png'
];

// تثبيت: تخزين جميع الملفات
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(OFFLINE_ASSETS).catch((err) => {
        console.warn('[SW] Some assets failed to cache:', err);
      });
    }).then(() => self.skipWaiting())
  );
});

// تفعيل: حذف الكاش القديم
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// اعتراض الطلبات:
// • ملفات التطبيق الأساسية (الصفحة، index.js، index.css): الشبكة أولاً ثم الكاش
//   ⇒ يصل الإصدار الجديد فور نشره، ويبقى التطبيق يعمل دون إنترنت
// • باقي الملفات (خطوط، صور): الكاش أولاً
const isCore = (req) => req.mode === 'navigate' || /\/(index\.html|assets\/index\.(js|css))$/.test(new URL(req.url).pathname);
self.addEventListener('fetch', (event) => {
  // تجاهل الطلبات غير HTTP، وغير GET، والطلبات لأصل آخر (مثل خادم المزامنة على الشبكة)
  if (!event.request.url.startsWith('http') || event.request.method !== 'GET') return;
  if (new URL(event.request.url).origin !== self.location.origin) return;

  const save = (response) => {
    if (response && response.status === 200 && response.type === 'basic') {
      const clone = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
    }
    return response;
  };

  if (isCore(event.request)) {
    event.respondWith(
      fetch(event.request).then(save).catch(() =>
        caches.match(event.request).then((c) => c || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).then(save).catch(() => {
      if (event.request.mode === 'navigate') return caches.match('./index.html');
    }))
  );
});
