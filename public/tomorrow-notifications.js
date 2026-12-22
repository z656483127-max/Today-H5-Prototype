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
  /* task-126 深链：系统推送 ?notif=<通知id> 定位到对应通知/页面/任务/日期；actionRoute 的 ?date= / ?routineId= 也能直接打开。 */
  function urlParam(name) {
    try {
      if (typeof window === 'undefined' || !window.location || typeof window.location.search !== 'string') return '';
      var value = new URLSearchParams(window.location.search).get(name);
      return typeof value === 'string' ? value : '';
    } catch (e) { return ''; }
  }
  function itemOccurrenceStart(item) {
    if (!item || typeof item !== 'object') return null;
    if (typeof item.occurrenceStart === 'string' && isFinite(Date.parse(item.occurrenceStart))) return item.occurrenceStart;
    var meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
    var raw = meta.occurrenceStart || meta.start;
    return typeof raw === 'string' && isFinite(Date.parse(raw)) ? raw : null;
  }
  function itemRefId(item) {
    if (!item || typeof item !== 'object') return '';
    if (typeof item.refId === 'string' && item.refId) return item.refId;
    var meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
    return meta.taskId || meta.routineId || meta.eventId || '';
  }
  function routeParam(route, name) {
    if (typeof route !== 'string' || !route) return '';
    var q = route.indexOf('?');
    if (q < 0) return '';
    try { return new URLSearchParams(route.slice(q + 1)).get(name) || ''; } catch (e) { return ''; }
  }

  var items = [], unread = 0, loaded = false, loadFailed = false, degraded = false, degradedReason = '';
  var entryBtn = null, badge = null, banner = null, drawer = null, drawerBody = null, lastFocus = null, syncMark = null;
  var timer = null, backoffMs = POLL_MS, inflight = false, firstLoad = true;
  var pendingNotifId = urlParam('notif').slice(0, 160), deepLinkHandled = false;

  function listPayload(data) {
    return data && typeof data === 'object' && Array.isArray(data.items) ? data : null;
  }
  function renderEntryState() {
    if (!entryBtn) return;
    var mode = loadFailed ? 'error' : (degraded ? 'stale' : 'ok');
    entryBtn.setAttribute('data-sync', mode);
    if (entryBtn.classList) {
      entryBtn.classList.toggle('ntf-entry-error', mode === 'error');
      entryBtn.classList.toggle('ntf-entry-stale', mode === 'stale');
    }
    var label;
    if (mode === 'error') label = '到点提醒（同步失败，点击查看并重试）';
    else if (mode === 'stale') label = '到点提醒（可能不是最新，点击查看并重试）';
    else label = unread > 0 ? '到点提醒，' + unread + ' 条未读' : '到点提醒';
    entryBtn.setAttribute('aria-label', label);
    try { entryBtn.title = mode === 'error' ? '提醒同步失败，点击查看并重试' : (mode === 'stale' ? '提醒可能不是最新，点击查看并重试' : ''); } catch (e) {}
    if (syncMark) syncMark.hidden = mode === 'ok';
    if (drawer) drawer.setAttribute('data-sync', mode);
  }
  function renderBadge() {
    if (!badge) return;
    var text = unread > 99 ? '99+' : String(unread);
    if (badge.textContent !== text) badge.textContent = text;
    var show = unread > 0;
    if (badge.hidden === show) badge.hidden = !show;
    renderEntryState();
  }
  function showBanner(item) {
    if (!banner) return;
    while (banner.firstChild) banner.removeChild(banner.firstChild);
    var label = item.title || item.text || '到点提醒';
    var bPrefix = item.kind === 'routine' ? '例程提醒：' : (item.kind === 'task_due' ? '任务到期：' : '到点提醒：');
    /* 二总融合 M4：文字分两行——模板一行 + 主控补的一句（到点后几秒才到，见 refreshBannerVoice） */
    var body = el('span', 'ntf-banner-body');
    body.appendChild(el('span', 'ntf-banner-text', bPrefix + label));
    var sayText = voiceSay(item);
    if (sayText) body.appendChild(el('span', 'ntf-banner-say', sayText));
    banner.appendChild(body);
    banner._id = String(item.id || '');
    banner._say = sayText;
    var view = el('button', 'ntf-banner-btn', '查看'); view.type = 'button';
    view.addEventListener('click', function () { hideBanner(); openDrawer(); });
    var ok = el('button', 'ntf-banner-btn', '知道了'); ok.type = 'button';
    ok.addEventListener('click', hideBanner);
    banner.appendChild(view); banner.appendChild(ok);
    banner.hidden = false;
    clearTimeout(banner._t);
    banner._t = setTimeout(hideBanner, 12000);
  }
  function voiceSay(item) {
    var v = item && item.voice;
    return v && v.decision === 'SAY' && typeof v.say === 'string' ? v.say : '';
  }
  /* 横幅还开着、主控的那一句后到了：补进横幅并重新计时；没有就什么都不做（模板提醒早已显示） */
  function refreshBannerVoice() {
    if (!banner || banner.hidden || !banner._id || banner._say) return;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it && String(it.id) === banner._id && voiceSay(it)) {
        var body = banner.querySelector('.ntf-banner-body');
        if (body) body.appendChild(el('span', 'ntf-banner-say', voiceSay(it)));
        banner._say = voiceSay(it);
        clearTimeout(banner._t);
        banner._t = setTimeout(hideBanner, 12000);
        return;
      }
    }
  }
  function hideBanner() { if (banner) { banner.hidden = true; clearTimeout(banner._t); } }

  function applyData(data, opts) {
    items = Array.isArray(data && data.items) ? data.items : [];
    unread = typeof (data && data.unread) === 'number' ? data.unread
      : items.filter(function (x) { return x && !x.seenAt; }).length;
    loaded = true; loadFailed = false;
    /* degraded=true：本次响应来自旧读口兜底，或主读口 200 但服务端补收失败（degraded 标记）。都不得冒充最新。 */
    degraded = !!(opts && opts.stale) || !!(data && data.degraded === true);
    degradedReason = (opts && opts.stale) ? 'legacy' : (data && data.degraded === true ? 'partial' : '');
    renderBadge();
    if (drawer && !drawer.hidden) renderList();
    refreshBannerVoice();
    if (!opts || !opts.skipBanner) {
      var seen = promptedIds();
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it && it.id && !it.seenAt && seen.indexOf(it.id) < 0) {
          markPrompted(it.id);
          if (!firstLoad) {
            showBanner(it);
            /* 主控补一句通常在到点后 1–3 秒写好：横幅弹出后再快速拉两次，拿到就补进横幅 */
            if (!voiceSay(it)) { setTimeout(pollNow, 4000); setTimeout(pollNow, 10000); }
          }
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
      if (res && res.ok && listPayload(res.data)) return { res: res, source: 'inbox' };
      return fetchJson('/api/tomorrow/notifications?limit=50').then(function (legacy) {
        if (legacy && legacy.ok && listPayload(legacy.data)) return { res: legacy, source: 'legacy' };
        return { res: null, source: null };
      });
    }).catch(function () {
      return { res: null, source: null };
    }).then(function (outcome) {
      inflight = false;
      var payload = outcome && outcome.res ? listPayload(outcome.res.data) : null;
      if (payload) {
        backoffMs = POLL_MS;
        /* 旧读口仅作兜底：成功也不冒充最新，保留可见提示与重试，等主读口恢复后清除。 */
        applyData(payload, { stale: outcome.source !== 'inbox' });
      } else {
        /* 主读口与旧读口都失败/响应不是合法列表：不丢旧列表、不伪装空或最新，标记同步失败并退避。 */
        loadFailed = true;
        backoffMs = Math.min(backoffMs * 2, 240000);
        renderBadge();
        if (drawer && !drawer.hidden) renderList();
      }
      schedule();
      handleDeepLink();
    });
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(poll, backoffMs);
  }
  function pollNow() { backoffMs = POLL_MS; clearTimeout(timer); poll(); }

  function jump(item) {
    closeDrawer();
    if (!item || typeof item !== 'object') return;
    if (item.kind === 'task_due') {
      /* R8.10：任务到期提醒点开 → 任务页；task-126：优先用 refId/actionRoute 打开具体任务详情，不再只滚列表顶部。 */
      var taskId = itemRefId(item) || routeParam(item.actionRoute, 'taskId') || routeParam(item.actionRoute, 'task');
      if (taskId && typeof window.__tmOpenTaskById === 'function') {
        try { if (window.__tmOpenTaskById(taskId)) return; } catch (e) {}
      }
      if (taskId && typeof item.actionRoute === 'string' && /[?&]taskId=/.test(item.actionRoute) && window.location && typeof window.location.assign === 'function') {
        window.location.assign(item.actionRoute);
        return;
      }
      var tt = document.querySelector('.tab[data-tab="tasks"]'); if (tt) tt.click();
      setTimeout(function () { var box = document.getElementById('taskListView') || document.getElementById('taskList') || document.querySelector('[data-tasks-list]') || document.querySelector('.tasks-list'); if (box && box.scrollIntoView) box.scrollIntoView({ block: 'start' }); }, 350);
      return;
    }
    if (item.kind === 'routine') {
      var routineId = itemRefId(item) || routeParam(item.actionRoute, 'routineId');
      var t = document.querySelector('.tab[data-tab="tasks"]'); if (t) t.click();
      setTimeout(function () {
        var r = document.getElementById('v4Routines');
        if (!r && typeof window.__v4RefreshRoutines === 'function') { try { window.__v4RefreshRoutines(); } catch (_) {} }
        setTimeout(function () {
          var box = document.getElementById('v4Routines');
          if (!box) { return; }
          box.dataset.open = '1';
          var det = box.querySelector('details'); if (det) { det.open = true; }
          var target = (routineId && /^[A-Za-z0-9._-]{1,160}$/.test(routineId)) ? box.querySelector('[data-rt-toggle="' + routineId + '"], [data-rt-del="' + routineId + '"]') : null;
          if (target && target.scrollIntoView) { target.scrollIntoView({ block: 'center' }); }
          else if (box.scrollIntoView) { box.scrollIntoView({ block: 'start' }); }
        }, 350);
      }, 350);
    } else {
      /* 先真的切到「我的」日历，再按 occurrenceStart（真实发生时刻，含跨午夜）定位到事件当天；旧记录回退 fireAt；再滚到日程卡。 */
      var m = document.querySelector('.tab[data-tab="mine"]'); if (m) m.click();
      var start = itemOccurrenceStart(item) || item.fireAt;
      setTimeout(function () {
        if (typeof window.__tmOpenSchedDay === 'function' && start) { try { window.__tmOpenSchedDay(start); } catch (_) {} }
        setTimeout(function () {
          var c = document.getElementById('schedCard'); if (c && c.scrollIntoView) { c.scrollIntoView({ block: 'start' }); }
        }, 120);
      }, 300);
    }
  }
  function openLinkedDate(dateKey) {
    var clean = /^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || '')) ? String(dateKey) : '';
    if (!clean) return false;
    var m = document.querySelector('.tab[data-tab="mine"]'); if (m) m.click();
    setTimeout(function () {
      if (typeof window.__tmOpenSchedDay === 'function') { try { window.__tmOpenSchedDay(clean + 'T00:00:00+08:00'); } catch (_) {} }
      setTimeout(function () { var c = document.getElementById('schedCard'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'start' }); }, 120);
    }, 300);
    return true;
  }
  function openLinkedRoutine(routineId) {
    if (!/^[A-Za-z0-9._-]{1,160}$/.test(String(routineId || ''))) return false;
    var t = document.querySelector('.tab[data-tab="tasks"]'); if (t) t.click();
    setTimeout(function () {
      if (typeof window.__v4RefreshRoutines === 'function') { try { window.__v4RefreshRoutines(); } catch (_) {} }
      setTimeout(function () {
        var box = document.getElementById('v4Routines'); if (!box) return;
        box.dataset.open = '1';
        var det = box.querySelector('details'); if (det) det.open = true;
        var target = box.querySelector('[data-rt-toggle="' + routineId + '"], [data-rt-del="' + routineId + '"]');
        if (target && target.scrollIntoView) target.scrollIntoView({ block: 'center' });
        else if (box.scrollIntoView) box.scrollIntoView({ block: 'start' });
      }, 350);
    }, 350);
    return true;
  }
  function handleDeepLink() {
    if (deepLinkHandled) return;
    if (pendingNotifId) {
      if (loadFailed) return; // 同步失败时保留待处理，等重试/下一次成功
      deepLinkHandled = true;
      var want = pendingNotifId; pendingNotifId = '';
      var found = null;
      for (var i = 0; i < items.length; i++) { if (items[i] && String(items[i].id) === want) { found = items[i]; break; } }
      if (found) { markSeen([found.id], found); return; }
      /* F18-02（交接 §4）：铃铛只拉最近 50 条，更早的通知深链会落空 → 不在这 50 条里时按上限再找一次（服务端上限 200）。
         还找不到 = 已删除/作废/不存在：不跳空页，打开通知中心看当前有效列表。 */
      if (items.length >= 50) {
        fetchJson('/api/tomorrow/notifications?limit=200').then(function (res) {
          var list = res && res.ok && res.data && Array.isArray(res.data.items) ? res.data.items : [];
          var hit = null;
          for (var j = 0; j < list.length; j++) { if (list[j] && String(list[j].id) === want) { hit = list[j]; break; } }
          if (hit) markSeen([hit.id], hit); else openDrawer();
        });
        return;
      }
      openDrawer(); // 已被删除/作废/不存在：不跳空页，打开通知中心看当前有效列表
      return;
    }
    var dateKey = urlParam('date');
    if (dateKey) { if (openLinkedDate(dateKey)) deepLinkHandled = true; return; }
    var routineId = urlParam('routineId');
    if (routineId) { if (openLinkedRoutine(routineId)) deepLinkHandled = true; return; }
    /* ?task= / ?tab=tasks&taskId= 由 chat 主入口 openTaskLink 打开任务详情；主入口已处理则这里不重复请求。 */
    var taskId = urlParam('task') || (urlParam('tab') === 'tasks' ? urlParam('taskId') : '');
    if (taskId) {
      if (window.__tmDeepLinkTaskHandled) { deepLinkHandled = true; return; }
      if (typeof window.__tmOpenTaskById === 'function') {
        deepLinkHandled = true;
        try { if (!window.__tmOpenTaskById(taskId)) deepLinkHandled = false; } catch (e) { deepLinkHandled = false; }
      }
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
    var noticeKind = loadFailed ? 'error' : (degraded ? 'stale' : '');
    if (drawer) drawer.setAttribute('data-sync', loadFailed ? 'error' : (degraded ? 'stale' : 'ok'));
    if (noticeKind) {
      /* 同步失败/兜底通道：固定安全文案 + 重试；绝不回显服务端错误/路径/owner/堆栈，也不显示「暂时没有提醒」假空。 */
      var box = el('div', 'ntf-state ntf-state-' + noticeKind);
      box.setAttribute('role', 'alert');
      box.setAttribute('data-sync', noticeKind);
      var noteText;
      if (loadFailed) {
        noteText = !loaded ? '提醒暂时读不到，可能是服务暂时不可用，请稍后重试。'
          : (items.length ? '提醒同步失败，下面显示的是上次的提醒，可能不是最新。' : '提醒同步失败，暂时无法确认有没有新提醒，请稍后重试。');
      } else {
        if (degradedReason === 'partial') {
          noteText = items.length ? '提醒同步不完整，本次补收没有完成，下面显示的是已保存的提醒，可能不是最新。'
            : '提醒同步不完整，本次补收没有完成，暂时无法确认有没有到点提醒，请稍后重试。';
        } else {
          noteText = items.length ? '提醒同步不完整，当前显示的是备用通道的数据，可能不是最新。'
            : '提醒同步不完整，暂时无法确认有没有到点提醒，请稍后重试。';
        }
      }
      box.appendChild(el('p', 'ntf-note', noteText));
      var retry = el('button', 'btn btn-ghost ntf-retry', '重试'); retry.type = 'button';
      retry.addEventListener('click', pollNow);
      box.appendChild(retry); drawerBody.appendChild(box);
      if (!items.length) return;
    } else if (!items.length) {
      /* 首次请求还在路上时先显示读取中，不把「尚未加载」伪装成「没有提醒」；只有成功加载到空列表才显示空态。 */
      drawerBody.appendChild(el('p', 'ntf-note', loaded ? '暂时没有到点提醒' : '正在读取提醒…'));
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
      /* 二总融合 M4：到点时主控补的一句（只有 voice.decision=SAY 才有；没有就不显示，旧行逐字不变） */
      if (item.voice && item.voice.decision === 'SAY' && item.voice.say) main.appendChild(el('span', 'ntf-text ntf-say', String(item.voice.say)));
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
    /* 同步失败/备用通道时在铃铛上给一个可见的「!」标记（不依赖外部 CSS，错误/降级状态也能被看到）。 */
    syncMark = el('span', 'ntf-sync-mark', '!');
    syncMark.hidden = true;
    syncMark.setAttribute('aria-hidden', 'true');
    syncMark.style.cssText = 'position:absolute;top:1px;right:1px;width:14px;height:14px;border-radius:50%;background:#b42318;color:#fff;font-size:11px;line-height:14px;text-align:center;font-weight:700;pointer-events:none;';
    entryBtn.appendChild(syncMark);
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
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { pollNow(); handleDeepLink(); } });
    window.addEventListener('focus', function () { pollNow(); handleDeepLink(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  window.__tmOpenNotifications = openDrawer;
  window.__tmPollNotifications = pollNow;
  window.__tmHandleNotificationLink = handleDeepLink;
})();
