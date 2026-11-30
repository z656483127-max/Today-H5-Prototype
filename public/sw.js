// Tomorrow SW —— 摘除版（2026-11-30）：旧 UI 时代的缓存 Worker 全面摘除。
// 行为：安装/激活时清空全部缓存并注销自己，让浏览器永久不再缓存 muse 页面。
// 用户决策：直接摘除旧的；新 UI 需要旧功能时从旧 UI 归档（D:\chatgpt today验证路径\旧UI归档-20261130\）扫。
// 推送订阅后续若重启，会用新的 SW 策略（页面永不缓存），届时另起版本。
const VERSION = 'tomorrow-pwa-removed-v3';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .catch(() => self.registration.unregister())
  );
});

// 任何请求一律直连网络，零拦截
self.addEventListener('fetch', () => {});
