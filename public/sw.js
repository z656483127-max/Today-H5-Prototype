// Tomorrow muse Service Worker（P2）：核心页缓存 + 推送通知 + 通知点击跳转。
// 效果定义（同 P1 三条）：该推的推 / 不该推的不推 / 点通知跳对。
// 推送 payload 契约：{ title, body, url?, tag?, data? }；url 缺省跳 /tomorrow-muse.html?tab=today。
// 展示与跳转全在 payload；SW 不自行决定推不推（决策在后端/主线程），也不打印任何凭据。
const VERSION = 'tomorrow-pwa-v2';
// v2：不再缓存 muse 页面本身（UI 高频更新，缓存页面会让用户吃到旧版——2026-11-30 用户实锤"还是旧 UI"）；
//     只缓存静态资源（manifest/图标）。页面永远走网络。
const CORE_ASSETS = [
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 静态资源 cache-first；其余（含 muse 页面/API/流）一律网络直连，不拦截
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!CORE_ASSETS.some((p) => url.pathname === p)) return;
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }))
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = (event.data && event.data.json()) || {}; } catch (_) { /* 非 JSON payload 忽略，不弹未知通知 */ }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Tomorrow';
  const body = typeof data.body === 'string' ? data.body : '';
  const tag = typeof data.tag === 'string' ? data.tag : undefined;
  const payloadUrl = typeof data.url === 'string' && data.url ? data.url : '/tomorrow-muse.html?tab=today';
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: payloadUrl },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/tomorrow-muse.html?tab=today';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
