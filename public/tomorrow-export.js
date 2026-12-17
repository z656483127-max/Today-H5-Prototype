/* public/tomorrow-export.js —— 「导出我的数据」前端入口（PR-08 / 隐私 C5）
 *
 * 只读：GET /api/tomorrow/export → 下载一份 JSON（记忆 + 任务 + 偏好 + 卡片索引，只含本人）。
 * 不写 localStorage、不改任何本机缓存；未接后端 / 本地演示模式显式提示，不假装成功。
 *
 * 接入方式（public/tomorrow.html 只加一个 <script>，不涨行数门）：
 *   · 页面加载后把「导出我的数据」按钮插到「我的」页 #mineMore 之前；
 *   · 账号模式用同源 cookie 鉴权；demo 模式沿用页面同款 POST /api/tomorrow/session 取会话令牌
 *     （x-p5-session）。同源部署时 API base 为空；window.TOMORROW_API_BASE 显式设值时跟随。
 */
(function () {
  'use strict';

  var EXPORT_PATH = '/api/tomorrow/export';

  function apiBase() {
    if (typeof window === 'undefined') return '';
    if (window.TOMORROW_API_BASE === null) return null; // 显式本地模式：零请求
    var b = typeof window.TOMORROW_API_BASE === 'string' ? window.TOMORROW_API_BASE : '';
    return String(b).replace(/\/+$/, '');
  }

  // 页面输入框/按钮在演示模式下走 /api/tomorrow/session；账号模式下该端点 404 → null，改用 cookie。
  function sessionToken() {
    if (typeof window !== 'undefined' && typeof window.__tmSessionToken === 'function') return window.__tmSessionToken(); // 12-10：与页面共用一份会话令牌
    if (typeof fetch !== 'function') return Promise.resolve(null);
    var b = apiBase();
    if (b === null) return Promise.resolve(null);
    return fetch(b + '/api/tomorrow/session', { method: 'POST', cache: 'no-store' })
      .then(function (r) { return r && r.ok ? r.json() : null; })
      .then(function (j) { return j && j.token ? j.token : null; })
      .catch(function () { return null; });
  }

  var toastEl = null, toastTimer = null;
  function toast(msg) {
    try {
      var pageToast = document.getElementById('toast'), pageText = document.getElementById('toastText');
      if (pageToast && pageText) {
        pageText.textContent = msg;
        pageToast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { pageToast.classList.remove('show'); }, 2500);
        return;
      }
      // 页面没有 toast 时用最小兜底（不依赖页面内部函数，外壳同样式变量）。
      if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.setAttribute('role', 'status');
        toastEl.setAttribute('aria-live', 'polite');
        toastEl.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:9999;' +
          'max-width:calc(100% - 32px);background:var(--color-ink-1,#1b1b18);color:#fff;font-size:14px;' +
          'line-height:1.5;padding:10px 16px;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,.18)';
        document.body.appendChild(toastEl);
      }
      toastEl.textContent = msg;
      toastEl.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toastEl.hidden = true; }, 2500);
    } catch (_) { /* 提示失败不影响导出 */ }
  }

  function stamp() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  function download(text, fileName) {
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }

  function exportMyData() {
    if (typeof fetch !== 'function') {
      toast('当前浏览器不支持导出');
      return Promise.resolve(false);
    }
    var b = apiBase();
    if (b === null) {
      toast('本地演示模式没有可导出的服务端数据');
      return Promise.resolve(false);
    }
    return sessionToken().then(function (token) {
      var headers = { 'X-Requested-With': 'fetch' };
      if (token) headers['x-p5-session'] = token;
      return fetch(b + EXPORT_PATH, { method: 'GET', headers: headers, cache: 'no-store', credentials: 'same-origin' });
    }).then(function (res) {
      if (!res || !res.ok) {
        if (res && res.status === 401) toast('登录已过期，请重新登录后再导出');
        else if (res && res.status === 403) toast('没有导出权限，请重新登录');
        else if (res && res.status === 404) toast('当前部署未开放数据导出');
        else if (res && res.status === 503) toast('数据暂时不可读，请稍后再试');
        else toast('导出失败，请稍后再试');
        return false;
      }
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (_) { data = null; }
        if (!data || data.object !== 'owner-data-export') {
          toast('导出内容异常，未保存文件');
          return false;
        }
        download(text, 'tomorrow-my-data-' + stamp() + '.json');
        var c = data.counts || {};
        toast('已导出：记忆 ' + (c.memory || 0) + ' · 任务 ' + (c.tasks || 0) +
          ' · 偏好 ' + (c.preferences || 0) + ' · 卡片 ' + (c.cards || 0));
        return true;
      });
    }).catch(function () {
      toast('导出失败，请检查网络后重试');
      return false;
    });
  }

  function insertEntry() {
    if (document.getElementById('exportMyData')) return; // 幂等：重复注入不重复
    var anchor = document.querySelector('#page-mine [data-sub="usage"]') || document.getElementById('mineMore');
    var card = anchor && anchor.parentNode;
    if (!card) return; // 只在「我的」页注入；锚点不在就不出现
    var btn = document.createElement('button');
    btn.className = 'mine-row';
    btn.type = 'button';
    btn.id = 'exportMyData';
    var label = document.createElement('span');
    label.className = 't';
    label.textContent = '导出我的数据';
    var sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = '记忆、任务、偏好、卡片索引打包成一份 JSON；只含你自己的数据';
    label.appendChild(sub);
    var chev = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    chev.setAttribute('class', 'chev');
    chev.setAttribute('width', '18');
    chev.setAttribute('height', '18');
    chev.setAttribute('viewBox', '0 0 24 24');
    chev.setAttribute('fill', 'none');
    chev.setAttribute('stroke', 'currentColor');
    chev.setAttribute('stroke-width', '1.8');
    chev.setAttribute('stroke-linecap', 'round');
    chev.setAttribute('stroke-linejoin', 'round');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'm9 6 6 6-6 6');
    chev.appendChild(path);
    btn.appendChild(label);
    btn.appendChild(chev);
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      exportMyData().then(function () {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
      });
    });
    card.insertBefore(btn, anchor.id === 'mineMore' ? anchor : anchor.nextSibling);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', insertEntry);
  else insertEntry();

  window.TomorrowExport = { run: exportMyData, insertEntry: insertEntry };
})();
