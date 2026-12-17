// 到点提醒/通知中心（补位批 P0-A · 2026-12-14；2026-12-16 B1 读口对齐）。
// 读取走 /api/tomorrow/views/inbox（与旧 /api/tomorrow/notifications 同一数据源；旧读口保留兜底），
// 标记已读仍走 POST /api/tomorrow/notifications：轮询惰性补收、未读入口+红点、通知中心抽屉、
// 到点 banner（同 id 只提示一次）、点条目标已读并跳转、全部已读。
// 独立小文件（同 tomorrow-memory-anchors.js 模式）：文本一律 textContent，不拼 HTML；
// fetch 带 cookie + X-Requested-With + __tmSessionToken 守卫；不改 N5 本地通知开关。
(function () {
  'use strict';
  var POLL_MS = 30000;
  var PROMPTED_KEY = 'tm-notify-prompted';
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function base() {
    if (window.TomorrowAPI && typeof window.TomorrowAPI.base === 'function') return window.TomorrowAPI.base();
    return '';
  }
  function token() {
    if (typeof window.__tmSessionToken === 'function') return window.__tmSessionToken();
    return Promise.resolve(null);
  }
  function fetchJson(path, method, body) {
    if (!method || method === 'GET') return window.TomorrowAPI.getResult(path);
    var b = base();
    if (b === null || typeof fetch !== 'function') return Promise.resolve({ ok: false, status: 0, data: null });
    return token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch' }; if (tk) h['x-p5-session'] = tk;
      var opt = { method: method || 'GET', headers: h, credentials: 'same-origin', cache: 'no-store' };
      if (body !== undefined) { h['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
      return fetch(b + path, opt);
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, status: r.status, data: j }; },
        function () { return { ok: r.ok, status: r.status, data: null }; });
    }).catch(function () { return { ok: false, status: 0, data: null }; });
  }
  function fmtFire(v) {
    var ms = typeof v === 'number' ? v : Date.parse(v || '');
    if (!isFinite(ms)) return '';
    try {
      var parts = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(new Date(ms));
      var m = {};
      parts.forEach(function (p) { m[p.type] = p.value; });
      return m.month + '月' + m.day + '日 ' + m.hour + ':' + m.minute + (Number(m.second) ? ':' + m.second : '');
    } catch (e) {
      var d = new Date(ms), p2 = function (n) { return (n < 10 ? '0' : '') + n; };
      return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + (d.getSeconds() ? ':' + p2(d.getSeconds()) : '');
    }
  }
  function promptedIds() {
    try { var a = JSON.parse(localStorage.getItem(PROMPTED_KEY) || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function markPrompted(id) {
    try {
      var a = promptedIds(); if (a.indexOf(id) < 0) a.push(id);
      localStorage.setItem(PROMPTED_KEY, JSON.stringify(a.slice(-200)));
    } catch (e) {}
  }

  var items = [], unread = 0, loaded = false, loadFailed = false;
  var entryBtn = null, badge = null, banner = null, drawer = null, drawerBody = null, lastFocus = null;
  var timer = null, backoffMs = POLL_MS, inflight = false, firstLoad = true;

  function renderBadge() {
    if (!badge) return;
    var text = unread > 99 ? '99+' : String(unread);
    if (badge.textContent !== text) badge.textContent = text;
    var show = unread > 0;
    if (badge.hidden === show) badge.hidden = !show;
    if (entryBtn) entryBtn.setAttribute('aria-label', show ? '到点提醒，' + unread + ' 条未读' : '到点提醒');
  }
  function showBanner(item) {
    if (!banner) return;
    while (banner.firstChild) banner.removeChild(banner.firstChild);
    var label = item.title || item.text || '到点提醒';
    var bPrefix = item.kind === 'routine' ? '例程提醒：' : (item.kind === 'task_due' ? '任务到期：' : '到点提醒：');
    banner.appendChild(el('span', 'ntf-banner-text', bPrefix + label));
    var view = el('button', 'ntf-banner-btn', '查看'); view.type = 'button';
    view.addEventListener('click', function () { hideBanner(); openDrawer(); });
    var ok = el('button', 'ntf-banner-btn', '知道了'); ok.type = 'button';
    ok.addEventListener('click', hideBanner);
    banner.appendChild(view); banner.appendChild(ok);
    banner.hidden = false;
    clearTimeout(banner._t);
    banner._t = setTimeout(hideBanner, 12000);
  }
  function hideBanner() { if (banner) { banner.hidden = true; clearTimeout(banner._t); } }

  function applyData(data, opts) {
    items = Array.isArray(data && data.items) ? data.items : [];
    unread = typeof (data && data.unread) === 'number' ? data.unread
      : items.filter(function (x) { return x && !x.seenAt; }).length;
    loaded = true; loadFailed = false;
    renderBadge();
    if (drawer && !drawer.hidden) renderList();
    if (!opts || !opts.skipBanner) {
      var seen = promptedIds();
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it && it.id && !it.seenAt && seen.indexOf(it.id) < 0) {
          markPrompted(it.id);
          if (!firstLoad) showBanner(it);
          break;
        }
      }
      /* 首拉把既有未读都记为已提示，避免一进页面连弹旧提醒；红点仍在 */
      if (firstLoad) items.forEach(function (x) { if (x && x.id && !x.seenAt) markPrompted(x.id); });
    }
    firstLoad = false;
  }
  function poll() {
    if (inflight || document.hidden) { schedule(); return; }
    inflight = true;
    fetchJson('/api/tomorrow/views/inbox?limit=50').then(function (res) {
      /* B1 对齐：优先新只读视图；旧后端/视图异常时回退原列表接口，不改变铃铛行为。 */
      if (res.ok && res.data) return res;
      return fetchJson('/api/tomorrow/notifications?limit=50');
    }).then(function (res) {
      inflight = false;
      if (res.ok && res.data) { backoffMs = POLL_MS; applyData(res.data); }
      else {
        loadFailed = true;
        backoffMs = Math.min(backoffMs * 2, 240000);
        if (drawer && !drawer.hidden && !loaded) renderList();
      }
      schedule();
    });
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(poll, backoffMs);
  }
  function pollNow() { backoffMs = POLL_MS; clearTimeout(timer); poll(); }

  function jump(item) {
    closeDrawer();
    if (item.kind === 'task_due') {
      /* R8.10：任务到期提醒点开 → 任务页（到点提醒和任务放在同一个铃铛里） */
      var tt = document.querySelector('.tab[data-tab="tasks"]'); if (tt) tt.click();
      setTimeout(function () { var box = document.getElementById('taskListView') || document.getElementById('taskList') || document.querySelector('[data-tasks-list]') || document.querySelector('.tasks-list'); if (box && box.scrollIntoView) box.scrollIntoView({ block: 'start' }); }, 350);
      return;
    }
    if (item.kind === 'routine') {
      var t = document.querySelector('.tab[data-tab="tasks"]'); if (t) t.click();
      setTimeout(function () {
        var r = document.getElementById('v4Routines');
        if (!r && typeof window.__v4RefreshRoutines === 'function') { try { window.__v4RefreshRoutines(); } catch (_) {} }
        setTimeout(function () {
          var box = document.getElementById('v4Routines');
          if (!box) { return; }
          box.dataset.open = '1';
          var det = box.querySelector('details'); if (det) { det.open = true; }
          if (box.scrollIntoView) { box.scrollIntoView({ block: 'start' }); }
        }, 350);
      }, 350);
    } else {
      /* lead 复验修正：先真的切到「我的」日历，再定位到事件当天（用事件开始时间，跨午夜提醒不跑偏）；再滚到日程卡 */
      var m = document.querySelector('.tab[data-tab="mine"]'); if (m) m.click();
      var start = (item.meta && (item.meta.occurrenceStart || item.meta.start)) || item.fireAt;
      setTimeout(function () {
        if (typeof window.__tmOpenSchedDay === 'function' && start) { try { window.__tmOpenSchedDay(start); } catch (_) {} }
        setTimeout(function () {
          var c = document.getElementById('schedCard'); if (c && c.scrollIntoView) { c.scrollIntoView({ block: 'start' }); }
        }, 120);
      }, 300);
    }
  }
  function markSeen(ids, item) {
    var prevItems = items, prevUnread = unread;
    items = items.map(function (x) {
      if (!ids || ids.indexOf(x.id) >= 0) { var c = {}; for (var k in x) c[k] = x[k]; c.seenAt = c.seenAt || new Date().toISOString(); return c; }
      return x;
    });
    unread = items.filter(function (x) { return !x.seenAt; }).length;
    renderBadge(); if (drawer && !drawer.hidden) renderList();
    fetchJson('/api/tomorrow/notifications', 'POST', ids ? { ids: ids } : {}).then(function (res) {
      if (!res.ok) { items = prevItems; unread = prevUnread; renderBadge(); if (drawer && !drawer.hidden) renderList(); }
      else pollNow();
    });
    if (item) jump(item);
  }
  function renderList() {
    if (!drawerBody) return;
    while (drawerBody.firstChild) drawerBody.removeChild(drawerBody.firstChild);
    if (!loaded && loadFailed) {
      var box = el('div', 'ntf-state');
      box.appendChild(el('p', 'ntf-note', '提醒暂时读不到，检查一下网络再试。'));
      var retry = el('button', 'btn btn-ghost ntf-retry', '重试'); retry.type = 'button';
      retry.addEventListener('click', pollNow);
      box.appendChild(retry); drawerBody.appendChild(box); return;
    }
    if (!items.length) {
      drawerBody.appendChild(el('p', 'ntf-note', '暂时没有到点提醒'));
      return;
    }
    items.forEach(function (item) {
      var row = el('button', 'ntf-item' + (item.seenAt ? '' : ' ntf-unread'));
      row.type = 'button';
      var main = el('span', 'ntf-main');
      /* R10.3：铃铛行直接标类型（日程 / 例程 / 任务），不再都叫「到点提醒」分不清。 */
      var nKind = item.kind === 'routine' ? '例程' : (item.kind === 'task_due' ? '任务' : '日程');
      main.appendChild(el('span', 'ntf-kind ntf-kind-' + (item.kind || 'reminder'), nKind));
      main.appendChild(el('span', 'ntf-title', item.title || (item.kind === 'routine' ? '定时例程' : (item.kind === 'task_due' ? '任务到期' : '提醒'))));
      if (item.text && item.text !== item.title) main.appendChild(el('span', 'ntf-text', item.text));
      var when = fmtFire(item.fireAt);
      if (when) main.appendChild(el('span', 'ntf-time', when));
      row.appendChild(main);
      if (!item.seenAt) row.appendChild(el('span', 'ntf-dot'));
      row.addEventListener('click', function () { markSeen([item.id], item); });
      drawerBody.appendChild(row);
    });
  }
  function ensureDrawer() {
    if (drawer) return drawer;
    drawer = el('div', 'ntf-scrim'); drawer.hidden = true;
    var sheet = el('div', 'ntf-sheet');
    sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', '通知中心');
    var head = el('div', 'ntf-head');
    head.appendChild(el('h3', 'ntf-h', '到点提醒'));
    var all = el('button', 'btn btn-quiet ntf-all', '全部已读'); all.type = 'button';
    all.addEventListener('click', function () { markSeen(null, null); });
    var close = el('button', 'btn btn-quiet ntf-close', '关闭'); close.type = 'button';
    close.addEventListener('click', closeDrawer);
    head.appendChild(all); head.appendChild(close);
    drawerBody = el('div', 'ntf-body');
    sheet.appendChild(head); sheet.appendChild(drawerBody);
    drawer.appendChild(sheet);
    drawer.addEventListener('click', function (e) { if (e.target === drawer) closeDrawer(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drawer && !drawer.hidden) closeDrawer(); });
    document.body.appendChild(drawer);
    return drawer;
  }
  function openDrawer() {
    ensureDrawer();
    lastFocus = document.activeElement;
    drawer.hidden = false;
    renderList();
    pollNow();
  }
  function closeDrawer() {
    if (!drawer) return;
    drawer.hidden = true;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
  }
  function ensureEntry() {
    if (entryBtn) return;
    entryBtn = el('button', 'ntf-entry'); entryBtn.type = 'button';
    entryBtn.setAttribute('aria-label', '到点提醒');
    entryBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/></svg>';
    badge = el('span', 'ntf-badge', '0'); badge.hidden = true;
    entryBtn.appendChild(badge);
    entryBtn.addEventListener('click', openDrawer);
    banner = el('div', 'ntf-banner'); banner.hidden = true;
    banner.setAttribute('role', 'status');
    document.body.appendChild(entryBtn);
    document.body.appendChild(banner);
    renderBadge();
  }
  function init() {
    ensureEntry();
    poll();
    document.addEventListener('visibilitychange', function () { if (!document.hidden) pollNow(); });
    window.addEventListener('focus', pollNow);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  window.__tmOpenNotifications = openDrawer;
  window.__tmPollNotifications = pollNow;
})();
