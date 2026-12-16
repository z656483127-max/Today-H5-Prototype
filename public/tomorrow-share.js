/* public/tomorrow-share.js —— W4 今晚冲刺：分享（记忆单条 / 记忆摘要 / 产物卡）
   独立小文件（IIFE / 零 import / 零依赖 / ES5）。只读：不发任何写请求，不改任何记忆/产物。
   策略：优先 navigator.share({title,text})；不可用/被拒（AbortError 除外）→ 复制到剪贴板
        （navigator.clipboard.writeText → 降级 execCommand('copy')），Toast「已复制，可粘贴分享」/「已分享」。
   不伪造分享链接页/短链：只有系统分享或纯文本摘要。动态文本一律 esc()/textContent，防 XSS。
   挂点全部运行时注入 + 事件委托：记忆卡（#factList .mem-item）由 renderFacts 重绘、历史产物卡（.v4-file）由
   tomorrow-v4.js 的 fileCards 在流式结束后重写；Muse W5 合入后，实时生成还会出回执卡
   .rc-card[data-receipt="artifact"]（tomorrow-chat.js addArtifactReceipt）。两类产物卡都补挂分享按钮，
   这里用 MutationObserver 幂等补挂，不改原文件。 */
(function () {
  'use strict';
  var SUMMARY_TTL = 20000; /* 画像/摘要缓存 20s；数据变更事件会立即失效 */
  var cache = { at: 0, text: '', pending: null, error: false, gen: 0 };
  var ICON_SHARE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/></svg>';
  var ICON_SHARE_SM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 14.5V4"/><path d="m8 7.8 4-4 4 4"/><path d="M5.5 12.5V19a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6.5"/></svg>';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function toast(msg) {
    if (typeof window.showToast === 'function') { try { window.showToast(msg, 2200); return; } catch (e) {} }
    var old = document.getElementById('tmnToast');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var el = document.createElement('div');
    el.id = 'tmnToast'; el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:70;max-width:86vw;padding:10px 14px;border-radius:12px;background:rgba(20,20,20,.9);color:#fff;font-size:14px;line-height:1.45;text-align:center';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2600);
  }
  function you(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); }
  function clip(s, n) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s;
  }

  /* ---------------- 剪贴板 / 系统分享 ---------------- */
  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.setAttribute('aria-hidden', 'true');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;font-size:16px';
    (document.body || document.documentElement).appendChild(ta);
    var ok = false;
    try {
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, ta.value.length); } catch (e) {}
      ok = !!document.execCommand('copy');
    } catch (e2) { ok = false; }
    if (ta.parentNode) { ta.parentNode.removeChild(ta); }
    return ok;
  }
  function copyText(text) {
    var s = String(text == null ? '' : text);
    if (!s) { return Promise.resolve(false); }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        return Promise.resolve(navigator.clipboard.writeText(s)).then(function () { return true; }, function () { return legacyCopy(s); });
      } catch (e) {}
    }
    return Promise.resolve(legacyCopy(s));
  }
  /* 返回 'shared' | 'copied' | 'aborted' | 'failed'。navigator.share 必须在用户手势的同步栈里先调用（这里正是）。 */
  function shareOrCopy(title, text) {
    if (navigator.share) {
      try {
        return Promise.resolve(navigator.share({ title: title, text: text })).then(function () { return 'shared'; }, function (err) {
          if (err && err.name === 'AbortError') { return 'aborted'; }
          return copyText(text).then(function (ok) { return ok ? 'copied' : 'failed'; });
        });
      } catch (e) { /* 同步抛错 → 走复制 */ }
    }
    return copyText(text).then(function (ok) { return ok ? 'copied' : 'failed'; });
  }
  function announce(result) {
    if (result === 'shared') { toast('已分享'); }
    else if (result === 'copied') { toast('已复制，可粘贴分享'); }
    else if (result === 'failed') { toast('没复制成，请稍后再试'); }
    /* 'aborted'：用户自己取消了系统分享，不打扰 */
  }

  /* ---------------- 记忆页：工具条（分享我的记忆摘要） ---------------- */
  function ensureMemoryBar() {
    var page = document.getElementById('page-memory');
    if (!page) { return null; }
    var bar = document.getElementById('tmnMemBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'tmnMemBar';
      bar.className = 'tmn-membar';
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', '记忆工具');
    }
    if (!bar.parentNode) {
      var prof = document.getElementById('memProfileCard');
      /* 放在画像卡上方（页头下第一行）：画像卡很长时按钮仍在记忆页顶部一眼可见 */
      if (prof && prof.parentNode === page) { page.insertBefore(bar, prof); }
      else {
        var topics = document.getElementById('v4MemTopics');
        if (topics && topics.parentNode === page) { page.insertBefore(bar, topics); }
        else { page.insertBefore(bar, page.firstChild); }
      }
    }
    return bar;
  }
  function paintSummaryReady() {
    var btn = document.getElementById('tmnShareSummary');
    if (!btn) { return; }
    btn.setAttribute('data-tmn-ready', cache.text ? '1' : (cache.error ? 'err' : '0'));
  }
  function ensureSummaryButton() {
    var bar = ensureMemoryBar();
    if (!bar || document.getElementById('tmnShareSummary')) { paintSummaryReady(); return; }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'tmnShareSummary';
    btn.className = 'tmn-mem-btn';
    btn.setAttribute('data-tmn-ready', '0');
    btn.setAttribute('aria-label', '分享我的记忆摘要');
    btn.innerHTML = ICON_SHARE + '<span>分享我的记忆摘要</span>'; /* 静态文案 */
    bar.insertBefore(btn, bar.firstChild);
    paintSummaryReady();
  }

  /* ---------------- 记忆摘要文本（只读接口；读不到退回事实前几条，再不行明确说没有） ---------------- */
  function apiGet(path) {
    var api = window.TomorrowAPI;
    if (!api || typeof api.get !== 'function') { return Promise.resolve(null); }
    try { return Promise.resolve(api.get(path)).catch(function () { return null; }); } catch (e) { return Promise.resolve(null); }
  }
  function fetchSummaryRaw() { return apiGet('/api/tomorrow/memory/summary'); }
  function fetchFactsRaw() {
    return apiGet('/api/tomorrow/memory?scope=global&limit=200').then(function (d) {
      if (d && Array.isArray(d.items)) { return d.items; }
      return apiGet('/api/tomorrow/memory?scope=global').then(function (x) { return x && Array.isArray(x.items) ? x.items : null; });
    });
  }
  function formatSummary(d, facts) {
    if (d && d.state === 'fresh') {
      var body = '';
      if (Array.isArray(d.sections) && d.sections.length) {
        body = d.sections.map(function (s) {
          if (!s) { return ''; }
          return you((s.title ? s.title + '：' : '') + (s.text || '')).trim();
        }).filter(Boolean).join('\n');
      }
      if (!body && d.text) { body = you(d.text).trim(); }
      if (body) { return '「我对你的了解」摘录：\n' + clip(body, 620) + '\n—— 来自 Tomorrow 的记忆'; }
    }
    if (!facts || !facts.length) { return ''; }
    var list = facts.filter(function (f) { return f && f.text && String(f.text).trim() && (f.type || 'fact') !== 'taboo'; });
    if (!list.length) { return ''; }
    var lines = list.slice(0, 6).map(function (f) { return '· ' + clip(you(f.text), 72); });
    return '「我对你的了解」摘录：\n' + lines.join('\n') + '\n（共 ' + list.length + ' 条记忆）\n—— 来自 Tomorrow 的记忆';
  }
  function refreshSummary(force) {
    if (cache.pending) { return cache.pending; }
    if (!force && cache.at && Date.now() - cache.at < SUMMARY_TTL && cache.text) { return Promise.resolve(cache.text); }
    var gen = cache.gen;
    var p = fetchSummaryRaw().then(function (d) {
      if (d && d.state === 'fresh') {
        var t = formatSummary(d, null);
        if (t) { return { text: t, error: false }; }
      }
      return fetchFactsRaw().then(function (facts) {
        return { text: formatSummary(d, facts), error: facts === null };
      });
    }).catch(function () {
      return { text: '', error: true };
    }).then(function (r) {
      if (cache.pending === p) { cache.pending = null; }
      if (gen !== cache.gen) { return cache.text; } /* 期间数据已变更：丢弃这次旧结果 */
      cache.at = Date.now();
      cache.text = r.text || '';
      cache.error = !!r.error;
      paintSummaryReady();
      return cache.text;
    });
    cache.pending = p;
    return p;
  }
  function onSummaryClick(btn) {
    if (btn.getAttribute('data-tmn-busy') === '1') { return; }
    var ready = !!cache.text && cache.at && (Date.now() - cache.at < SUMMARY_TTL);
    if (ready) {
      /* 手势还在同步栈里：优先系统分享 */
      shareOrCopy('我对你的了解 · Tomorrow', cache.text).then(announce);
      return;
    }
    btn.setAttribute('data-tmn-busy', '1');
    btn.setAttribute('aria-busy', 'true');
    refreshSummary(true).then(function (text) {
      btn.removeAttribute('data-tmn-busy');
      btn.removeAttribute('aria-busy');
      if (!text) {
        toast(cache.error ? '记忆摘要暂时没取到，稍后再试' : '还没有可以分享的记忆摘要，先去记几件事吧');
        return;
      }
      shareOrCopy('我对你的了解 · Tomorrow', text).then(announce);
    });
  }

  /* ---------------- 记忆卡：轻量「分享」脚注（事件委托 + 幂等补挂） ---------------- */
  function factTextOf(item) {
    if (!item) { return ''; }
    var txt = item.querySelector('.txt');
    if (!txt) { return ''; }
    var clone = txt.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('.tag,.decl,.mem-chev,.v4-topic'), function (n) { if (n.parentNode) { n.parentNode.removeChild(n); } });
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function ensureFactButtons() {
    var list = document.getElementById('factList');
    /* 只在主网格（全部/对话/语音/文档）挂；关于我/最近变了/已过时等次级列表不是「事实卡」 */
    if (!list || !list.classList.contains('mem-grid')) { return; }
    var items = Array.prototype.filter.call(list.children, function (el) { return el && el.classList && el.classList.contains('mem-item'); });
    items.forEach(function (item) {
      if (item.getAttribute('data-tmn-share') === '1') { return; }
      var text = factTextOf(item);
      if (!text) { return; }
      item.setAttribute('data-tmn-share', '1');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tmn-mem-share';
      btn.setAttribute('data-tmn-fact-share', '1');
      btn.setAttribute('aria-label', '分享这条记忆：' + clip(text, 28));
      btn.innerHTML = ICON_SHARE_SM + '<span>分享</span>'; /* 文本 static；事实文案不进 HTML */
      item.appendChild(btn);
    });
  }
  function shareFact(item) {
    var text = factTextOf(item);
    if (!text) { toast('这条记忆还没加载完，稍后再试'); return; }
    var payload = '「我对你的了解」摘录：' + clip(text, 150);
    shareOrCopy('我对你的了解 · Tomorrow', payload).then(announce);
  }

  /* ---------------- 产物卡（历史 .v4-file + 实时回执 .rc-card[data-receipt="artifact"]）：分享产物名 + 完整链接 ---------------- */
  function ensureFileButtons() {
    $$('#chatBody .v4-file').forEach(function (card) {
      if (card.querySelector('.tmn-file-share')) { return; }
      var name = ((card.querySelector('.v4-file-n b') || {}).textContent || '').trim() || '产物';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tmn-file-share';
      btn.setAttribute('data-tmn-file-share', '1');
      btn.setAttribute('aria-label', '分享「' + clip(name, 40) + '」');
      btn.innerHTML = ICON_SHARE_SM; /* 纯图标，文本在点击时读取 */
      var go = card.querySelector('.v4-file-go');
      if (go && go.parentNode === card) { card.insertBefore(btn, go); } else { card.appendChild(btn); }
    });
    /* Muse W5 回执卡：实时 artifact.created 渲染成 .rc-card.rc-artifact（.rc-title 产物名 / a.rc-open 链接）。
       历史消息重载时由 v4 fileCards 重建成 .v4-file，两条路径都要有「分享」。 */
    $$('#chatBody .rc-card[data-receipt="artifact"]').forEach(function (card) {
      if (card.querySelector('.tmn-rc-share')) { return; }
      var link = card.querySelector('a.rc-open[href]') || card.querySelector('.rc-actions a[href]');
      if (!link) { return; } /* 没有链接的产物卡不伪造分享 */
      var name = ((card.querySelector('.rc-title') || {}).textContent || '').trim() || '产物';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost rc-btn tmn-rc-share';
      btn.setAttribute('data-tmn-file-share', '1');
      btn.setAttribute('aria-label', '分享「' + clip(name, 40) + '」');
      btn.innerHTML = ICON_SHARE_SM + '<span>分享</span>';
      var actions = card.querySelector('.rc-actions');
      if (actions) { actions.appendChild(btn); } else { card.appendChild(btn); }
    });
  }
  function absoluteUrl(href) {
    href = String(href || '').trim();
    if (!href) { return ''; }
    if (/^https?:\/\//i.test(href)) { return href; }
    if (href.charAt(0) === '/') { return location.origin + href; }
    try { return new URL(href, location.href).href; } catch (e) { return location.origin + '/' + href; }
  }
  function artifactInfo(card) {
    if (!card) { return null; }
    if (card.classList.contains('rc-card')) {
      var rca = card.querySelector('a.rc-open[href]') || card.querySelector('.rc-actions a[href]');
      var rn = ((card.querySelector('.rc-title') || {}).textContent || '').trim() || '产物';
      if (!rca) { return null; }
      return { name: rn, url: absoluteUrl(rca.getAttribute('href')) };
    }
    var name = ((card.querySelector('.v4-file-n b') || {}).textContent || '').trim() || '产物';
    var a = card.querySelector('a.v4-file-go');
    var href = a ? (a.getAttribute('href') || '') : '';
    if (!href) { return null; }
    return { name: name, url: absoluteUrl(href) };
  }
  function shareArtifact(card) {
    var info = artifactInfo(card);
    if (!info) { toast('这个产物没生成成功，分享不了'); return; }
    var payload = '我在 Tomorrow 生成了「' + info.name + '」：\n' + info.url;
    shareOrCopy(info.name + ' · Tomorrow', payload).then(announce);
  }

  /* ---------------- 事件委托（不 stopPropagation：原有按钮/卡片点击照常） ---------------- */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) { return; }
    var fs = t.closest('[data-tmn-fact-share]');
    if (fs) { var item = fs.closest('.mem-item'); if (item) { shareFact(item); } return; }
    var fb = t.closest('.tmn-file-share, .tmn-rc-share');
    if (fb) { var card = fb.closest('.v4-file, .rc-card'); if (card) { shareArtifact(card); } return; }
    var sb = t.closest('#tmnShareSummary');
    if (sb) { onSummaryClick(sb); return; }
  });

  /* ---------------- 观察器：记忆卡重绘 / 产物卡重写后自动补挂 ---------------- */
  var queued = false;
  function schedule() {
    if (queued) { return; }
    queued = true;
    setTimeout(function () {
      queued = false;
      ensureFactButtons();
      ensureFileButtons();
    }, 0);
  }
  function observe() {
    if (typeof MutationObserver !== 'function') { return; }
    var list = document.getElementById('factList');
    if (list) { new MutationObserver(schedule).observe(list, { childList: true, subtree: true }); }
    var cb = document.getElementById('chatBody');
    if (cb) { new MutationObserver(schedule).observe(cb, { childList: true, subtree: true }); }
    var pg = document.getElementById('page-memory');
    if (pg) { new MutationObserver(function () { ensureSummaryButton(); }).observe(pg, { childList: true }); }
  }
  /* 记忆页激活时预取摘要（系统分享需在点击手势里同步调用，提前备好文本）；数据变更失效后重取 */
  function isMemoryActive() {
    var pg = document.getElementById('page-memory');
    return !!(pg && pg.classList.contains('active'));
  }
  function maybePrefetch(force) {
    if (!force && cache.pending) { return; }
    if (!force && cache.text && cache.at && Date.now() - cache.at < SUMMARY_TTL) { return; }
    refreshSummary(!!force);
  }
  function watchMemory() {
    var pg = document.getElementById('page-memory');
    if (!pg) { return; }
    if (typeof MutationObserver === 'function') {
      new MutationObserver(function () { if (pg.classList.contains('active')) { maybePrefetch(false); } }).observe(pg, { attributes: true, attributeFilter: ['class'] });
    }
    if (pg.classList.contains('active')) { maybePrefetch(false); }
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.closest && t.closest('[data-tab="memory"],[data-nav="memory"],[data-goto="memory"]')) {
        setTimeout(function () { if (isMemoryActive()) { maybePrefetch(false); } }, 260);
      }
    }, true);
  }
  document.addEventListener('tomorrow:data-changed', function () {
    cache.gen += 1;
    cache.at = 0; cache.text = ''; cache.pending = null; cache.error = false;
    paintSummaryReady();
    if (isMemoryActive()) { maybePrefetch(true); }
  });

  function init() {
    ensureSummaryButton();
    ensureFactButtons();
    ensureFileButtons();
    observe();
    watchMemory();
    /* 只在记忆页预取摘要文本；聊天/今日首屏由画像卡自身按需读取，避免两个调用方重复 GET。
       记忆页激活时 watchMemory() 的观察器/入口点击会触发 maybePrefetch()。 */
    setTimeout(function () { if (isMemoryActive()) { refreshSummary(false); } }, 700);
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
})();
