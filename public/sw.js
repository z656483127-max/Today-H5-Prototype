// Tomorrow Service Worker —— v4（2026-11-30 · 修 G4）
// 三个要求一次满足：
//   ① 正常注册并长期存活（推送必须：push / notificationclick 事件需要活的 Worker）
//   ② 不缓存页面（只缓存 manifest + 图标；UI 高频更新，缓存页面会让用户吃到旧版）
//   ③ install 时清一次旧缓存（把用户浏览器里 v1 时代缓存的旧 UI 页面清掉）
// 历史：v1 缓存页面→用户看旧 UI；v2 去页面缓存但旧 SW 未更新；v3 自杀版→推送失效（G4）；v4 恢复并被 Claude 复核。
const VERSION = 'tomorrow-pwa-v4';
const CORE_ASSETS = ['/manifest.json', '/icon-192.png', '/icon-512.png'];
const DEFAULT_URL = '/tomorrow.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k)))) // ③ 清旧缓存（含 v1 的 muse 页面）
      .then(() => caches.open(VERSION))
      .then((cache) => cache.addAll(CORE_ASSETS)) // ② 只预缓存图标/manifest
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()) // ① 正常存活，不 unregister
  );
});

// 静态资源 cache-first；页面 / API / 流一律网络直连（零拦截，杜绝旧页面）
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!CORE_ASSETS.includes(url.pathname)) return;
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

// A message can arrive after opt-out or account change. Check the current
// browser session and the subscription before displaying even a queued message.
async function pushCallback(path, body) {
  const opts = {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(body),
  };
  if (body.recipient) opts.headers['x-tomorrow-owner'] = body.recipient;
  try {
    let result = await fetch(path, opts);
    if (result.status === 401 || result.status === 403) {
      const session = await fetch('/api/tomorrow/session', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
      if (!session.ok) return null;
      const demo = await session.json();
      if (!demo.token || (body.recipient && demo.actor !== body.recipient)) return null;
      opts.headers['x-p5-session'] = demo.token;
      result = await fetch(path, opts);
    }
    return result.ok ? await result.json() : null;
  } catch { return null; }
}

// ① 推送接收（恢复 G4 前的推送能力）：payload = { title, body, url?, tag?, data? }
// 2026-11-30：data 里带 endpoint（G8 readToday 回写用——点击时按 endpoint 反查 actor 计数）
self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (e) { payload = {}; }
  const title = payload.title || 'Tomorrow';
  const base = payload.data || { url: payload.url || DEFAULT_URL };
  event.waitUntil((async () => {
    let endpoint = '';
    try {
      const sub = await self.registration.pushManager.getSubscription();
      endpoint = sub ? sub.endpoint : '';
    } catch (e) { /* 无订阅，不能核对本机归属 */ }
    if (!endpoint) return;
    const consent = await pushCallback('/api/tomorrow/push', {
      action: 'may_display', endpoint, recipient: payload.recipient, category: payload.category,
    });
    if (consent?.ok !== true || consent.allowed !== true) return;
    const data = Object.assign({}, base, { endpoint, recipient: payload.recipient });
    return self.registration.showNotification(title, {
      body: payload.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: payload.tag || undefined,
      data,
    });
  })());
});

function notificationTarget(raw) {
  const fallback = new URL(DEFAULT_URL, self.location.origin);
  try {
    const target = new URL(raw || DEFAULT_URL, fallback);
    if (target.origin !== fallback.origin) return fallback.href;
    // 2026-12-11：muse 展示页已归档（docs/archive/tomorrow-muse/，不再发布）；旧通知与历史链接继续回落到主入口。
    if (target.pathname === '/tomorrow-muse.html') target.pathname = fallback.pathname;
    return target.href;
  } catch (e) {
    return fallback.href;
  }
}

// ① 点击通知跳转（优先复用已开窗口）；G8 按当前会话及设备确认归属。
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { endpoint, recipient, url } = event.notification.data || {};
  event.waitUntil((async () => {
      const receipt = endpoint ? await pushCallback('/api/tomorrow/push/read', { endpoint, recipient }) : null;
      const target = notificationTarget(endpoint && !receipt ? DEFAULT_URL : url);
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of list) {
        try {
          if (!client.url || new URL(client.url).origin !== self.location.origin) continue;
          if (typeof client.navigate !== 'function') continue;
          const navigated = await client.navigate(target);
          if (navigated) return await navigated.focus();
        } catch (e) { /* 换一个窗口，必要时新开 */ }
      }
      return self.clients.openWindow(target);
  })());
});

// G7 打扰感写入口：只给实际收到这条通知的账号记账。
self.addEventListener('notificationclose', (event) => {
  const { endpoint, recipient } = event.notification.data || {};
  if (endpoint) {
    event.waitUntil(pushCallback('/api/tomorrow/push/interrupted', { endpoint, recipient }));
  }
});
