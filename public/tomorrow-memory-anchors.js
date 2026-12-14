// 记忆「依据」只读面板 + 记忆质量入口（W6 批C · 2026-12-14）。
// 独立小文件（同 tomorrow-memory-delete.js 模式）：装饰 .mem-item[data-fact-id] 挂「依据」按钮，
// 点开底部抽屉调 GET /api/tomorrow/memory/:id/anchors；记忆页「更多」里挂「记忆质量」折叠区
// 调 GET /api/tomorrow/memory/quality。只读、不改任何数据；文本一律 textContent，不拼 HTML；
// 不显示内部 id/路径/原始 JSON。暴露 window.__tmOpenAnchors(factId) 供任务/项目工作记忆区复用。
(function () {
  'use strict';
  function you(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function base() {
    if (window.TomorrowAPI && typeof window.TomorrowAPI.base === 'function') return window.TomorrowAPI.base();
    return '';
  }
  function token() {
    if (typeof window.__tmSessionToken === 'function') return window.__tmSessionToken();
    return Promise.resolve(null);
  }
  // 返回 {ok,status,data}；TomorrowAPI.get 吞状态码，这里要区分 404 与其他失败，故自带 fetch（同删除文件模式）
  function fetchJson(path) {
    var b = base();
    if (b === null || typeof fetch !== 'function') return Promise.resolve({ ok: false, status: 0, data: null, offline: true });
    return token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch' }; if (tk) h['x-p5-session'] = tk;
      return fetch(b + path, { headers: h, credentials: 'same-origin', cache: 'no-store' });
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, status: r.status, data: j }; },
        function () { return { ok: r.ok, status: r.status, data: null }; });
    }).catch(function () { return { ok: false, status: 0, data: null }; });
  }
  function fmtTime(v) {
    if (v == null || v === '') return '';
    var ms = typeof v === 'number' ? v : Date.parse(v);
    if (!isFinite(ms)) return '';
    try {
      var d = new Date(ms);
      var p = function (n) { return (n < 10 ? '0' : '') + n; };
      return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

  /* ---------- 依据抽屉 ---------- */
  var drawer = null, drawerBody = null, drawerTitle = null, lastFocus = null, currentFactId = null, loadSeq = 0;
  function ensureDrawer() {
    if (drawer) return drawer;
    drawer = el('div', 'anc-scrim'); drawer.hidden = true;
    var sheet = el('div', 'anc-sheet');
    sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', '这条记忆的依据');
    var head = el('div', 'anc-head');
    drawerTitle = el('h3', 'anc-title', '依据');
    var close = el('button', 'btn btn-quiet anc-close', '关闭'); close.type = 'button';
    close.addEventListener('click', closeDrawer);
    head.appendChild(drawerTitle); head.appendChild(close);
    drawerBody = el('div', 'anc-body');
    sheet.appendChild(head); sheet.appendChild(drawerBody);
    drawer.appendChild(sheet);
    drawer.addEventListener('click', function (e) { if (e.target === drawer) closeDrawer(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drawer && !drawer.hidden) closeDrawer(); });
    document.body.appendChild(drawer);
    return drawer;
  }
  function closeDrawer() {
    if (!drawer) return;
    drawer.hidden = true; loadSeq++;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
  }
  function setBody(node) {
    if (!drawerBody) return;
    while (drawerBody.firstChild) drawerBody.removeChild(drawerBody.firstChild);
    drawerBody.appendChild(node);
  }
  function stateBox(text, retryFactId) {
    var box = el('div', 'anc-state');
    box.appendChild(el('p', 'anc-note', text));
    if (retryFactId) {
      var b = el('button', 'btn btn-ghost anc-retry', '重试'); b.type = 'button';
      b.addEventListener('click', function () { loadAnchors(retryFactId); });
      box.appendChild(b);
    }
    return box;
  }
  function section(title) {
    var s = el('section', 'anc-sec');
    s.appendChild(el('h4', 'anc-sec-h', title));
    return s;
  }
  var KIND_LABEL = { task: '任务', project: '项目', artifact: '材料', event: '日程' };
  var OP_LABEL = { create: '记下', update: '更正', supersede: '被新的说法替代', restore: '恢复' };
  function renderAnchors(data) {
    var fact = (data && data.fact) || {};
    var a = (data && data.anchors) || {};
    var cov = (data && data.coverage) || {};
    var root = el('div', 'anc-root');
    if (fact.text) root.appendChild(el('p', 'anc-fact', you(fact.text)));

    // 它从哪来
    var s1 = section('它从哪来');
    var sources = Array.isArray(a.sources) ? a.sources : [];
    var quoted = sources.filter(function (s) { return s && (s.quote || s.label); });
    if (!quoted.length) {
      s1.appendChild(el('p', 'anc-note', '来源未记录。'));
    } else {
      quoted.slice(0, 3).forEach(function (s) {
        var item = el('div', 'anc-item');
        if (s.quote) item.appendChild(el('p', 'anc-quote', '“' + you(s.quote) + '”'));
        var meta = [s.label ? you(s.label) : '', fmtTime(s.at)].filter(Boolean).join(' · ');
        if (meta) item.appendChild(el('p', 'anc-meta', meta));
        s1.appendChild(item);
      });
    }
    root.appendChild(s1);

    // 什么时候
    var created = fmtTime(fact.createdAt), updated = fmtTime(fact.updatedAt);
    if (created || updated) {
      var s2 = section('什么时候记的');
      if (created) s2.appendChild(el('p', 'anc-line', '记下：' + created));
      if (updated && updated !== created) s2.appendChild(el('p', 'anc-line', '最近更新：' + updated));
      root.appendChild(s2);
    }

    // 版本变化（旧→新，最多 3 条）
    var versions = (Array.isArray(a.versions) ? a.versions : []).slice()
      .sort(function (x, y) { return (Date.parse(x && x.at) || 0) - (Date.parse(y && y.at) || 0); });
    if (versions.length > 1) {
      var s3 = section('改过几次');
      versions.slice(-3).forEach(function (v, i, arr) {
        var item = el('div', 'anc-item');
        var head = (OP_LABEL[v.op] || '更新') + (fmtTime(v.at) ? ' · ' + fmtTime(v.at) : '');
        item.appendChild(el('p', 'anc-meta', head + (i === arr.length - 1 ? '（现在）' : '')));
        if (v.text) item.appendChild(el('p', 'anc-line', you(v.text)));
        s3.appendChild(item);
      });
      root.appendChild(s3);
    }

    // 关联的工作
    var refs = Array.isArray(a.workRefs) ? a.workRefs : [];
    if (refs.length) {
      var s4 = section('关联的工作');
      refs.slice(0, 8).forEach(function (r) {
        if (!r) return;
        var label = (KIND_LABEL[r.kind] || '关联') + '：' + you(r.title || '（未命名）') + (fmtTime(r.at) ? ' · ' + fmtTime(r.at) : '');
        if (r.kind === 'task' || r.kind === 'project') {
          var b = el('button', 'anc-ref', label + ' ›'); b.type = 'button';
          b.addEventListener('click', function () {
            closeDrawer();
            // R4:用 ref.id 定位到具体任务/项目(tasks 侧暴露的打开函数);没有就退回切 tab
            var opened = false;
            try {
              if (r.kind === 'task' && r.id && typeof window.__tmOpenTask === 'function') opened = window.__tmOpenTask(r.id);
              else if (r.kind === 'project' && r.id && typeof window.__tmOpenProject === 'function') opened = window.__tmOpenProject(r.id);
            } catch (e) { opened = false; }
            if (!opened) {
              var tab = document.querySelector('.tab[data-tab="tasks"]');
              if (tab) tab.click();
              if (typeof window.showToast === 'function') window.showToast('没找到对应的' + (r.kind === 'project' ? '项目' : '任务') + '，先给你看任务列表');
            }
          });
          s4.appendChild(b);
        } else {
          s4.appendChild(el('p', 'anc-line', label));
        }
      });
      root.appendChild(s4);
    }

    // 为什么
    var why = a.why || fact.why;
    if (why) {
      var s5 = section('为什么记它');
      s5.appendChild(el('p', 'anc-line', you(why)));
      root.appendChild(s5);
    }

    // coverage 如实标注（不展示内部 notes 原文）
    var partial = ['sources', 'versions', 'workRefs'].some(function (k) { return cov[k] === 'partial' || cov[k] === 'unknown'; });
    if (partial) root.appendChild(el('p', 'anc-partial', '部分依据未记录，上面只列了能核对到的。'));
    setBody(root);
  }
  function loadAnchors(factId) {
    var seq = ++loadSeq;
    setBody(stateBox('正在找这条记忆的依据…'));
    fetchJson('/api/tomorrow/memory/' + encodeURIComponent(factId) + '/anchors').then(function (r) {
      if (seq !== loadSeq || !drawer || drawer.hidden) return;
      if (r.ok && r.data && r.data.object === 'memoryAnchors') { renderAnchors(r.data); return; }
      if (r.status === 404) { setBody(stateBox('这条记忆已经不在了，找不到它的依据。')); return; }
      if (r.offline) { setBody(stateBox('现在没连上，依据暂时看不了。')); return; }
      setBody(stateBox('依据没读出来，稍后再试。', factId));
    });
  }
  function openAnchors(factId) {
    if (!factId) return;
    ensureDrawer();
    currentFactId = String(factId);
    lastFocus = document.activeElement;
    if (drawerTitle) drawerTitle.textContent = '依据';
    drawer.hidden = false;
    loadAnchors(currentFactId);
    var close = drawer.querySelector('.anc-close');
    if (close) { try { close.focus(); } catch (e) {} }
  }
  window.__tmOpenAnchors = openAnchors;

  /* ---------- 记忆卡装饰：挂「依据」按钮（幂等、写前比对） ---------- */
  function attach(item) {
    if (!item || item.getAttribute('data-anc-ready')) return;
    var factId = item.getAttribute('data-fact-id');
    var row = item.querySelector('.row');
    if (!factId || !row) return;
    item.setAttribute('data-anc-ready', '1');
    var btn = el('button', 'btn btn-quiet', '依据'); btn.type = 'button'; btn.setAttribute('data-anchors', '');
    btn.setAttribute('aria-label', '看这条记忆的依据');
    btn.addEventListener('click', function (e) { e.stopPropagation(); openAnchors(factId); });
    row.appendChild(btn);
  }
  function scan() {
    var list = document.getElementById('factList');
    if (!list) return;
    Array.prototype.forEach.call(list.querySelectorAll('.mem-item[data-fact-id]:not([data-anc-ready])'), attach);
  }

  /* ---------- 记忆质量入口（「更多」折叠区内，可折叠） ---------- */
  var qualityLoaded = false, qualityLoading = false;
  function renderQuality(box, data) {
    while (box.firstChild) box.removeChild(box.firstChild);
    var dup = Array.isArray(data.duplicateGroups) ? data.duplicateGroups.length : null;
    var cand = Array.isArray(data.mergeCandidates) ? data.mergeCandidates.length : null;
    var rows = [
      ['一共记着', num(data.total)],
      ['已分类', num(data.themed)],
      ['还没分类', num(data.unlabeled)],
      ['待你确认', num(data.pendingCount)],
      ['疑似重复', dup]
    ];
    var grid = el('div', 'anc-q-grid');
    rows.forEach(function (r) {
      var cell = el('div', 'anc-q-cell');
      cell.appendChild(el('b', 'anc-q-n', r[1] == null ? '—' : String(r[1])));
      cell.appendChild(el('span', 'anc-q-l', r[0]));
      grid.appendChild(cell);
    });
    box.appendChild(grid);
    if (cand) box.appendChild(el('p', 'anc-partial', '另有 ' + cand + ' 对长得像、还没判断是不是同一件事。'));
    if (num(data.pendingCount) == null) box.appendChild(el('p', 'anc-partial', '待确认的数量这次没读到。'));
  }
  function loadQuality(box) {
    if (qualityLoading) return;
    qualityLoading = true;
    while (box.firstChild) box.removeChild(box.firstChild);
    box.appendChild(el('p', 'anc-note', '正在数你的记忆…'));
    fetchJson('/api/tomorrow/memory/quality').then(function (r) {
      qualityLoading = false;
      if (r.ok && r.data && r.data.object === 'memoryQuality') { qualityLoaded = true; renderQuality(box, r.data); return; }
      while (box.firstChild) box.removeChild(box.firstChild);
      box.appendChild(el('p', 'anc-note', r.offline ? '现在没连上，记忆质量暂时看不了。' : '记忆质量没读出来，稍后再试。'));
      var b = el('button', 'btn btn-ghost anc-retry', '重试'); b.type = 'button';
      b.addEventListener('click', function () { loadQuality(box); });
      box.appendChild(b);
    });
  }
  function mountQuality() {
    if (document.getElementById('memQuality')) return true;
    var moreBody = document.querySelector('#memMore .v4-more-body');
    var page = document.getElementById('page-memory');
    var host = moreBody || page;
    if (!host) return false;
    var d = document.createElement('details');
    d.className = 'card anc-quality'; d.id = 'memQuality';
    var sum = el('summary', 'anc-q-sum', '记忆质量');
    var box = el('div', 'anc-q-body');
    box.appendChild(el('p', 'anc-note', '点开看看我记着的这些记忆整理得怎么样。'));
    d.appendChild(sum); d.appendChild(box);
    d.addEventListener('toggle', function () { if (d.open && !qualityLoaded) loadQuality(box); });
    host.appendChild(d);
    return true;
  }

  function start() {
    scan();
    var list = document.getElementById('factList');
    if (list && typeof MutationObserver === 'function') new MutationObserver(scan).observe(list, { childList: true });
    if (!mountQuality() && typeof MutationObserver === 'function') {
      var page = document.getElementById('page-memory');
      if (page) {
        var mo = new MutationObserver(function () { if (mountQuality()) mo.disconnect(); });
        mo.observe(page, { childList: true, subtree: true });
      }
    }
    document.addEventListener('tomorrow:data-changed', function () { qualityLoaded = false; });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
