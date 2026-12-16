/* public/tomorrow-inspiration.js —— 对话页「灵感」= 动态「此刻可做」（P1-B · S1 · 2026-12-14）
   独立小文件（IIFE / 零 import / 零依赖 / ES5）。只做一件事：
     在输入区上方注入「灵感」入口 + 动态建议卡；建议来自 GET /api/tomorrow/suggestions（owner 真实任务/日程/记忆/待确认/材料/项目/最近对话）。
   行为：
     - 点某条建议 → 只填进 #composerInput 并聚焦，绝不自动发送；同时把该 id 记入当日冷却（localStorage，24h）并收起。
     - 「换一批」→ 携带已展示/已冷却的 exclude + refresh=1 再拉一批；同数据默认批次稳定，不随机变脸。
     - 空账号/无数据 → 服务端返回诚实通用起步（starter:true, personalized:false）；UI 明示「通用起步」。
     - 接口失败/超时 → 明示「没连上你的数据」+ 通用起步兜底（绝不假装个性化、不拿旧 6 句顶替）。
     - 监听 tomorrow:data-changed / 页面重新可见 / 再次展开（>30s 陈旧）时重拉；失败后可点重试。
   PROMPTS（旧 6 句）：仅保留作路由回归/静态审计 allowlist（docs/plan/今天对齐标准-v1.md），不再渲染、不再作为产品灵感来源。 */
(function () {
  'use strict';
  var STORE_KEY = 'tomorrow.inspiration.v1';
  var COOL_KEY = 'tomorrow.inspiration.cool.v1';
  var COOL_TTL_MS = 24 * 60 * 60 * 1000;
  var STALE_MS = 30 * 1000;
  var ENDPOINT = '/api/tomorrow/suggestions';
  var MAX_ITEMS = 5;

  /* LEGACY / allowlist only：旧 6 句「写死灵感」已下线，只保留给路由回归与静态审计 allowlist 明示引用；下面任何渲染/请求路径都不读它。 */
  var PROMPTS = [
    '帮我记一件事',
    '整理今天的安排',
    '把这周复盘一下',
    '给这件事列个待办计划',
    '生成一份提案文档',
    '把今天的安排做成可视化页'
  ];
  try { window.__TMN_INSPIRATION_LEGACY_PROMPTS = PROMPTS.slice(); } catch (e) {}

  /* 接口失败/超时时的诚实兜底：只给不依赖任何真实数据的通用起步句（不是旧 6 句，也不声称个性化）。 */
  var FALLBACK_STARTERS = ['先记一件今天想做的事', '设个提醒', '我还能做什么'];
  var ICON_SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 3.5l1.8 4.9 4.9 1.8-4.9 1.8L11 16.9 9.2 12 4.3 10.2l4.9-1.8L11 3.5Z"/><path d="M18.5 15.2l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1Z"/></svg>';
  var ICON_CHEV = '<svg class="tmn-insp-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  var bar = null, toggle = null, panel = null, hintEl = null, retryTimer = null, dataChangedTimer = null;

  var state = {
    items: [],          /* [{id,text,kind,reason,sourceRefs,starter,grounded,...}] */
    mode: '',           /* 'live' | 'mixed' | 'starter' | '' */
    personalized: false,
    businessDate: '',
    asOf: '',
    version: '',
    loading: false,
    error: false,
    errorCode: '',
    shown: [],          /* 本会话已展示过的 live id 累计（换一批时作为 exclude） */
    lastFetchAt: 0,
    fetchedOnce: false,
    batch: null
  };
  try { window.__tmnInspiration = { state: state }; } catch (e) {}

  function $(sel, root) { return (root || document).querySelector(sel); }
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
  function readOpen() {
    try {
      var v = localStorage.getItem(STORE_KEY);
      if (v === 'closed') { return false; }
      if (v === 'open') { return true; }
    } catch (e) {}
    return true; /* 首次进来展开；收起后记住，下次保持收起 */
  }
  function saveOpen(open) {
    try { localStorage.setItem(STORE_KEY, open ? 'open' : 'closed'); } catch (e) {}
  }
  function setOpen(open, remember) {
    if (!panel || !toggle) { return; }
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    try { document.documentElement.removeAttribute('data-insp-closed'); } catch (e) {}
    if (remember) { saveOpen(open); }
  }

  /* —— 当日冷却（点击过/已发送的 id 24h 内降温；id 自带业务日，跨日自然失效）—— */
  function readCool() {
    try {
      var raw = JSON.parse(localStorage.getItem(COOL_KEY) || '[]');
      var now = Date.now();
      var out = [];
      if (Array.isArray(raw)) {
        raw.forEach(function (x) { if (x && typeof x.id === 'string' && x.id && Number(x.exp) > now) { out.push({ id: x.id, exp: Number(x.exp) }); } });
      }
      return out;
    } catch (e) { return []; }
  }
  function coolAdd(id) {
    if (!id) { return; }
    try {
      var now = Date.now();
      var list = readCool().filter(function (x) { return x.id !== id; });
      list.push({ id: id, exp: now + COOL_TTL_MS });
      localStorage.setItem(COOL_KEY, JSON.stringify(list.slice(-40)));
    } catch (e) {}
  }
  /* 普通刷新只排除「已冷却(点过)」的 id（同数据→默认批次稳定）；「换一批」才叠加本会话已展示过的 id。 */
  function excludeForFetch(includeShown) {
    var seen = {}; var out = [];
    readCool().forEach(function (x) { if (!seen[x.id]) { seen[x.id] = 1; out.push(x.id); } });
    if (includeShown) { state.shown.forEach(function (id) { if (id && !seen[id]) { seen[id] = 1; out.push(id); } }); }
    return out.slice(-50);
  }

  function validItems(raw) {
    if (!Array.isArray(raw)) { return null; }
    var out = [];
    raw.forEach(function (it) {
      if (!it || typeof it !== 'object') { return; }
      var text = typeof it.text === 'string' ? it.text.replace(/\s+/g, ' ').trim() : '';
      if (!text || text.length > 200) { return; }
      out.push({
        id: typeof it.id === 'string' ? it.id : '',
        text: text,
        kind: typeof it.kind === 'string' ? it.kind : 'suggestion',
        action: typeof it.action === 'string' ? it.action : '',
        reason: typeof it.reason === 'string' ? it.reason : '',
        starter: it.starter === true || it.kind === 'starter',
        grounded: it.grounded === true,
        sourceRefs: Array.isArray(it.sourceRefs) ? it.sourceRefs : []
      });
      if (out.length >= MAX_ITEMS) { return; }
    });
    return out.slice(0, MAX_ITEMS);
  }

  function fetchSuggestions(refresh) {
    if (state.loading) { return; }
    state.loading = true;
    state.error = false;
    state.errorCode = '';
    if (!state.fetchedOnce) { render(); }
    var exclude = excludeForFetch(!!refresh);
    var url = ENDPOINT + '?surface=inspiration&limit=4';
    if (exclude.length) { url += '&exclude=' + encodeURIComponent(exclude.join(',')); }
    if (refresh) { url += '&refresh=1'; }
    var done = function (ok, data, code) {
      state.loading = false;
      state.fetchedOnce = true;
      state.lastFetchAt = Date.now();
      if (ok) {
        var items = validItems(data && data.items);
        if (items && items.length) {
          state.items = items;
          state.mode = typeof data.mode === 'string' ? data.mode : (items.every(function (x) { return x.starter; }) ? 'starter' : 'live');
          state.personalized = data.personalized === true && state.mode !== 'starter';
          state.businessDate = typeof data.businessDate === 'string' ? data.businessDate : '';
          state.asOf = typeof data.asOf === 'string' ? data.asOf : '';
          state.version = typeof data.version === 'string' ? data.version : '';
          state.batch = data.batch && typeof data.batch === 'object' ? data.batch : null;
          state.error = false; state.errorCode = '';
          items.forEach(function (it) {
            if (!it.starter && it.id && state.shown.indexOf(it.id) === -1) { state.shown.push(it.id); }
          });
          state.shown = state.shown.slice(-40);
          render();
          return;
        }
        ok = false; code = 'empty_response';
      }
      state.error = true;
      state.errorCode = code || 'request_failed';
      /* 已经有真实数据时不粗暴清空：保留上次结果，只在下方/顶部示警；首次失败则展示诚实兜底起步。 */
      if (!state.items.some(function (it) { return !it.starter; })) {
        state.items = FALLBACK_STARTERS.map(function (t, i) { return { id: '', text: t, kind: 'starter', action: 'starter', reason: '通用起步', starter: true, grounded: false, sourceRefs: [] }; });
        state.mode = 'starter';
        state.personalized = false;
      }
      render();
    };
    try {
      var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 9000) : null;
      fetch(url, { method: 'GET', credentials: 'same-origin', headers: { 'Accept': 'application/json' }, cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
        .then(function (res) {
          if (timer) { clearTimeout(timer); }
          if (!res || !res.ok) { return res && res.json ? res.json().catch(function () { return null; }).then(function (body) { done(false, null, 'http_' + (res && res.status)); }) : done(false, null, 'http_error'); }
          return res.json().then(function (body) { done(true, body, ''); }, function () { done(false, null, 'bad_json'); });
        })
        .catch(function (err) {
          if (timer) { clearTimeout(timer); }
          done(false, null, err && err.name === 'AbortError' ? 'timeout' : 'network');
        });
    } catch (e) {
      done(false, null, 'network');
    }
  }

  function clockLabel(iso) {
    var d = new Date(iso || '');
    if (isNaN(d.getTime())) { return ''; }
    var hh = d.getHours(); var mm = d.getMinutes();
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  }

  function sourceLine(data) {
    if (state.error) {
      return state.items.some(function (it) { return !it.starter; })
        ? '刷新失败 · 先显示上次的建议，可重试'
        : '没连上你的数据 · 先给几条通用起步（不是个性化推荐）';
    }
    if (state.mode === 'starter') { return '还没有足够的你的数据 · 先给几条通用起步'; }
    var t = clockLabel(state.asOf);
    if (state.mode === 'mixed') { return '部分来自你现在的安排' + (t ? ' · ' + t + ' 更新' : '') + ' · 其余是通用起步'; }
    return '根据你现在的安排生成' + (t ? ' · ' + t + ' 更新' : '');
  }

  /* S7：输入框 placeholder 采用当前 top 动态建议（「试试：…」）；无建议/失败用不发日期的通用占位（不编造例子）。 */
  function composerPlaceholderText() {
    var it = state.items && state.items[0];
    if (it && it.text) {
      var t = it.text.length > 26 ? it.text.slice(0, 26) + '…' : it.text;
      return '试试：' + t;
    }
    return '说说你现在想做什么';
  }
  function applyComposerPlaceholder() {
    var input = document.getElementById('composerInput');
    if (!input) { return; }
    var cur = input.placeholder || '';
    if (cur.indexOf('正在') === 0) { return; } /* 语音聆听/识别中由聊天脚本独占，不覆盖状态文案 */
    input.placeholder = composerPlaceholderText();
  }

  /* 纯 DOM 构建：所有动态文案走 textContent（不拼 HTML 注入）。 */
  function render() {
    if (!panel) { return; }
    while (panel.firstChild) { panel.removeChild(panel.firstChild); }

    var head = document.createElement('div');
    head.className = 'tmn-insp-head';
    var info = document.createElement('span');
    info.className = 'tmn-insp-srcline';
    info.id = 'tmInspSrcLine';
    info.textContent = state.loading && !state.items.length ? '正在读取你现在的安排…' : sourceLine();
    head.appendChild(info);
    var more = document.createElement('button');
    more.type = 'button';
    more.className = 'tmn-insp-more';
    more.setAttribute('data-tmn-more', '1');
    more.textContent = state.loading ? '换一批…' : '换一批';
    more.disabled = !!state.loading;
    more.setAttribute('aria-label', '换一批动态建议');
    head.appendChild(more);
    panel.appendChild(head);

    var grid = document.createElement('div');
    grid.className = 'tmn-insp-grid';
    state.items.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'tmn-insp-chip' + (it.starter ? ' tmn-insp-chip-starter' : '');
      b.setAttribute('data-tmn-say', it.text);
      if (it.id) { b.setAttribute('data-tmn-id', it.id); }
      b.setAttribute('data-tmn-kind', it.kind || '');
      b.title = (it.reason ? it.reason + ' · ' : '') + (it.starter ? '通用起步（不基于你的数据）' : '来自你的真实数据');
      var txt = document.createElement('span');
      txt.className = 'tmn-insp-chip-txt';
      txt.textContent = it.text;
      b.appendChild(txt);
      if (it.reason) {
        var why = document.createElement('span');
        why.className = 'tmn-insp-why';
        why.textContent = it.reason;
        b.appendChild(why);
      }
      grid.appendChild(b);
    });
    panel.appendChild(grid);

    if (state.error) {
      var foot = document.createElement('div');
      foot.className = 'tmn-insp-note';
      var msg = document.createElement('span');
      msg.textContent = '没连上你的数据，先给通用起步（不是个性化推荐）。';
      foot.appendChild(msg);
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'tmn-insp-retry';
      retry.setAttribute('data-tmn-retry', '1');
      retry.textContent = state.loading ? '重试中…' : '重试';
      retry.disabled = !!state.loading;
      foot.appendChild(retry);
      panel.appendChild(foot);
    } else if (state.mode === 'starter') {
      var note = document.createElement('div');
      note.className = 'tmn-insp-note';
      note.textContent = '还没有足够的你的数据：先给通用起步，不是个性化推荐；记下/安排一件事后这里会换成与此刻相关的建议。';
      panel.appendChild(note);
    } else if (state.mode === 'mixed') {
      var note2 = document.createElement('div');
      note2.className = 'tmn-insp-note';
      note2.textContent = '带「通用起步」的是兜底句；其余来自你现在的安排。';
      panel.appendChild(note2);
    }

    if (hintEl) {
      hintEl.textContent = state.loading && !state.items.length ? '正在读取你现在的安排…'
        : state.error ? '没连上数据 · 通用起步'
        : state.mode === 'starter' ? '通用起步 · 点一下填进输入框'
        : state.mode === 'mixed' ? '部分按你的安排 · 点一下填进输入框'
        : '按你现在的安排 · 点一下填进输入框';
    }
    applyComposerPlaceholder();
  }

  /* 点建议：只填输入框 + 聚焦 + 光标放末尾；不提交、不抢发。输入框不可用则 Toast。 */
  function pick(text, id) {
    var input = document.getElementById('composerInput');
    var usable = !!(input && !input.disabled && !input.readOnly);
    if (usable) {
      var rect = input.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { usable = false; } /* 所在页不可见/未挂载 */
    }
    if (!usable) { toast('输入框暂时不可用，稍后再试'); return; }
    if (id) { coolAdd(id); } /* 点过 → 当日冷却 */
    input.value = text;
    try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {} /* 触发原 autoGrow / 发送按钮态 */
    try { input.focus({ preventScroll: false }); } catch (e2) { try { input.focus(); } catch (e3) {} }
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e4) {}
    setOpen(false, true); /* 填完先收起，输入区不被占着；下次仍可点「灵感」再开 */
  }

  function ensureStyle() {
    if (document.getElementById('tmInspDynStyle')) { return; }
    var st = document.createElement('style');
    st.id = 'tmInspDynStyle';
    st.textContent =
      '.tmn-insp-head{display:flex;align-items:center;gap:6px;margin:0 0 6px;padding:0 2px}' +
      '.tmn-insp-srcline{flex:1;min-width:0;font-size:11.5px;line-height:1.35;color:var(--color-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.tmn-insp-more,.tmn-insp-retry{flex:none;min-height:28px;padding:2px 9px;border:1px solid var(--color-line-soft);border-radius:999px;background:var(--color-surface);color:var(--color-brand-ink);font-size:11.5px;font-weight:600;line-height:1.25;-webkit-tap-highlight-color:transparent}' +
      '.tmn-insp-more:disabled,.tmn-insp-retry:disabled{opacity:.55}' +
      '.tmn-insp-more:focus-visible,.tmn-insp-retry:focus-visible{outline:2px solid var(--color-brand);outline-offset:1px}' +
      '.tmn-insp-chip{flex-wrap:wrap;row-gap:1px}' +
      '.tmn-insp-chip-txt{flex:none;max-width:100%}' +
      '.tmn-insp-why{flex:1 0 100%;font-size:10.5px;line-height:1.3;color:var(--color-ink-3);font-weight:400}' +
      '.tmn-insp-note{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;line-height:1.4;color:var(--color-ink-3);margin:6px 2px 0}' +
      '.tmn-insp-retry{margin-left:auto}' +
      'html[data-effective="dark"] .tmn-insp-more,html[data-effective="dark"] .tmn-insp-retry{background:#2C2C2E;border-color:rgba(255,255,255,.08);color:#7cc4ff}' +
      'html.kb-open #tmInsp .tmn-insp-head{display:none}';
    try { (document.head || document.documentElement).appendChild(st); } catch (e) {}
  }

  function build() {
    if (document.getElementById('tmInsp')) { bar = document.getElementById('tmInsp'); panel = bar.querySelector('#tmInspPanel'); toggle = bar.querySelector('#tmInspToggle'); hintEl = bar.querySelector('.tmn-insp-hint'); if (!panel || !toggle) { return false; } ensureStyle(); wireToggle(); wirePanel(); setOpen(readOpen(), false); return true; }
    var page = document.getElementById('page-chat');
    var composer = document.getElementById('composer');
    if (!page || !composer || composer.parentNode !== page) { return false; }
    ensureStyle();
    bar = document.createElement('div');
    bar.id = 'tmInsp';
    bar.className = 'tmn-insp';
    bar.setAttribute('data-tmn-insp', '1');
    bar.innerHTML = '<button type="button" class="tmn-insp-toggle" id="tmInspToggle" aria-expanded="false" aria-controls="tmInspPanel">' +
        '<span class="tmn-insp-ic">' + ICON_SPARK + '</span><span class="tmn-insp-name">灵感</span>' +
        '<span class="tmn-insp-hint">按你现在的安排，点一下填进输入框</span>' + ICON_CHEV + '</button>' +
      '<div class="tmn-insp-panel" id="tmInspPanel" role="group" aria-label="此刻可做：根据你的数据生成的灵感建议" hidden></div>';
    panel = bar.querySelector('#tmInspPanel');
    toggle = bar.querySelector('#tmInspToggle');
    hintEl = bar.querySelector('.tmn-insp-hint');
    composer.parentNode.insertBefore(bar, composer); /* 位于 #chatBody 与 #composer 之间，不盖住消息/快捷问 */
    wireToggle();
    wirePanel();
    setOpen(readOpen(), false);
    return true;
  }

  function wireToggle() {
    if (!toggle || toggle.__tmnWired) { return; }
    toggle.__tmnWired = true;
    toggle.addEventListener('click', function () {
      var opening = panel.hidden;
      setOpen(opening, true);
      if (opening && (!state.fetchedOnce || state.error || Date.now() - state.lastFetchAt > STALE_MS)) { fetchSuggestions(false); }
    });
  }

  function wirePanel() {
    if (!panel || panel.__tmnWired) { return; }
    panel.__tmnWired = true;
    panel.addEventListener('click', function (e) {
      var t = e.target;
      var more = t && t.closest ? t.closest('[data-tmn-more]') : null;
      if (more && panel.contains(more)) { fetchSuggestions(true); return; }
      var retry = t && t.closest ? t.closest('[data-tmn-retry]') : null;
      if (retry && panel.contains(retry)) { fetchSuggestions(false); return; }
      var b = t && t.closest ? t.closest('[data-tmn-say]') : null;
      if (!b || !panel.contains(b)) { return; }
      pick(b.getAttribute('data-tmn-say') || '', b.getAttribute('data-tmn-id') || '');
    });
  }

  function scheduleDataRefresh() {
    if (dataChangedTimer) { return; }
    dataChangedTimer = setTimeout(function () {
      dataChangedTimer = null;
      if (panel && !panel.hidden) { fetchSuggestions(false); }
      else { state.lastFetchAt = 0; } /* 收起时不打扰；下次展开再拉 */
      refreshQuickChips(true); /* S2/S3：主/旁聊/Today 快捷随数据变同步刷新 */
    }, 350);
  }

  /* —— S2/S3：主聊/旁聊快捷 + Today 快捷（与 S1 同一动态建议服务）——
     容器 [data-tmn-quick="today|chat|side"] 由 tomorrow.html / sideStarterHtml 提供（旧静态句已移除）；
     本脚本拉 /api/tomorrow/suggestions?surface=…&limit=… 填充。点一下：Today 先切对话页，然后只填输入框+聚焦，
     不自动发送；失败/空数据 → 通用起步（FALLBACK_STARTERS，title 明示「通用起步/不是个性化推荐」）。
     旧 localStorage 会话快照里的静态 .chips 由 upgradeQuickContainers 就地升级为动态容器。 */
  var quickObserver = null, quickTimer = null;

  function quickSurfaceOf(container) {
    var s = container.getAttribute('data-tmn-quick');
    return s === 'today' || s === 'side' ? s : 'chat';
  }
  function quickLimitOf(surface) { return surface === 'today' ? 4 : 3; }
  function fillQuickChips(container, items, surface, error) {
    while (container.firstChild) { container.removeChild(container.firstChild); }
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = surface === 'today' ? 'btn btn-quiet' : 'chip';
      b.setAttribute('data-tmn-quick-text', it.text);
      if (it.id) { b.setAttribute('data-tmn-quick-id', it.id); }
      if (it.starter) { b.setAttribute('data-tmn-quick-starter', '1'); }
      b.textContent = it.text;
      b.title = it.starter
        ? (error ? '没连上你的数据 · 通用起步（不是个性化推荐）' : '通用起步（不基于你的数据）')
        : (it.reason ? it.reason : '来自你的真实数据');
      container.appendChild(b);
    });
    container.setAttribute('data-tmn-ready', error ? 'fallback' : '1');
  }
  function quickPick(container, text, id) {
    if (!text) { return; }
    var surface = quickSurfaceOf(container);
    if (id) { coolAdd(id); } /* 点过 → 与 S1 共用当日冷却 */
    if (surface === 'today') { try { if (typeof window.goTab === 'function') { window.goTab('chat'); } } catch (e) {} }
    var input = document.getElementById('composerInput');
    if (!input) { return; }
    input.value = text;
    try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch (e2) {}
    var focus = function () {
      try { input.focus({ preventScroll: false }); } catch (e3) { try { input.focus(); } catch (e4) {} }
      try { input.setSelectionRange(input.value.length, input.value.length); } catch (e5) {}
    };
    if (surface === 'today') { setTimeout(focus, 120); } else { focus(); }
    /* 不自动发：与 S1/设计口径一致，用户改完自己点发送 */
  }
  function wireQuickContainer(container) {
    if (container.__tmnQuickWired) { return; }
    container.__tmnQuickWired = true;
    container.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-tmn-quick-text]') : null;
      if (!b || !container.contains(b)) { return; }
      quickPick(container, b.getAttribute('data-tmn-quick-text') || '', b.getAttribute('data-tmn-quick-id') || '');
    });
  }
  function loadQuickChips(force) {
    var nodes = document.querySelectorAll('[data-tmn-quick]');
    Array.prototype.forEach.call(nodes, function (container) {
      wireQuickContainer(container);
      var surface = quickSurfaceOf(container);
      if (container.getAttribute('data-tmn-loading') === '1') { return; }
      if (!force && (container.getAttribute('data-tmn-ready') === '1' || container.getAttribute('data-tmn-ready') === 'fallback')) { return; }
      container.setAttribute('data-tmn-loading', '1');
      var exclude = readCool().map(function (x) { return x.id; });
      var url = ENDPOINT + '?surface=' + encodeURIComponent(surface) + '&limit=' + quickLimitOf(surface) + (exclude.length ? '&exclude=' + encodeURIComponent(exclude.slice(-50).join(',')) : '');
      var done = function (ok, body) {
        container.removeAttribute('data-tmn-loading');
        var items = ok ? validItems(body && body.items) : null;
        if (items && items.length) {
          fillQuickChips(container, items.slice(0, quickLimitOf(surface)), surface, false);
        } else {
          fillQuickChips(container, FALLBACK_STARTERS.slice(0, quickLimitOf(surface)).map(function (t) {
            return { id: '', text: t, kind: 'starter', starter: true, grounded: false, reason: '通用起步' };
          }), surface, true);
        }
      };
      try {
        var req;
        if (window.TomorrowAPI && typeof TomorrowAPI.get === 'function') {
          req = Promise.resolve(TomorrowAPI.get(url)).then(function (body) { if (!body) { throw new Error('http'); } return body; });
        } else {
          req = fetch(url, { method: 'GET', credentials: 'same-origin', headers: { 'Accept': 'application/json' }, cache: 'no-store' })
            .then(function (res) { if (!res || !res.ok) { throw new Error('http'); } return res.json(); });
        }
        req.then(function (body) { done(true, body); }, function () { done(false, null); });
      } catch (e) { done(false, null); }
    });
  }
  function upgradeQuickContainers() {
    /* 兼容 localStorage 旧会话快照里的静态 .chips：只升级 #chatBody 内的 .chips（不动其它 DOM）。 */
    var chat = document.getElementById('chatBody');
    if (!chat) { return; }
    var legacy = chat.querySelectorAll('.chips:not([data-tmn-quick])');
    Array.prototype.forEach.call(legacy, function (el) {
      el.setAttribute('data-tmn-quick', 'chat');
      el.setAttribute('aria-label', '快捷提问（动态建议）');
      el.removeAttribute('data-tmn-ready');
      el.removeAttribute('data-tmn-loading');
      while (el.firstChild) { el.removeChild(el.firstChild); }
    });
  }
  function refreshQuickChips(force) {
    upgradeQuickContainers();
    loadQuickChips(!!force);
  }
  function scheduleQuickRefresh(force) {
    if (quickTimer) { return; }
    quickTimer = setTimeout(function () { quickTimer = null; refreshQuickChips(!!force); }, 120);
  }
  function initQuickChips() {
    refreshQuickChips(false);
    try {
      var chat = document.getElementById('chatBody');
      if (chat && typeof MutationObserver === 'function') {
        quickObserver = new MutationObserver(function () { scheduleQuickRefresh(false); });
        quickObserver.observe(chat, { childList: true, subtree: true });
      }
    } catch (e) {}
  }
  function wireGlobalRefresh() {
    try { document.addEventListener('tomorrow:data-changed', scheduleDataRefresh); } catch (e) {}
    try {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'visible' || Date.now() - state.lastFetchAt <= STALE_MS) { return; }
        if (panel && !panel.hidden) { fetchSuggestions(false); }
        refreshQuickChips(true);
      });
    } catch (e2) {}
  }
  function start() {
    applyComposerPlaceholder();
    fetchSuggestions(false);
    initQuickChips();
    wireGlobalRefresh();
  }

  /* S5：给 tomorrow-v4.js 的空态起步（v4Quick）复用同一动态服务质量；失败返回通用起步（不假装个性化）。 */
  function tmnQuickFetch(surface, limit) {
    var surf = (surface === 'today' || surface === 'side') ? surface : 'chat';
    var lim = Math.max(3, Math.min(5, Number(limit) || 3));
    var exclude = readCool().map(function (x) { return x.id; });
    var url = ENDPOINT + '?surface=' + encodeURIComponent(surf) + '&limit=' + lim + (exclude.length ? '&exclude=' + encodeURIComponent(exclude.slice(-50).join(',')) : '');
    /* 快捷入口与灵感面板可能同时/先后取建议：统一走 TomorrowAPI.get 的并发合并/短缓存，失败保持原兜底；无 API 时回退 raw fetch。 */
    if (window.TomorrowAPI && typeof TomorrowAPI.get === 'function') {
      return Promise.resolve(TomorrowAPI.get(url)).then(function (body) {
        if (!body) { throw new Error('http'); }
        return body;
      }).then(function (body) {
        var items = validItems(body && body.items);
        if (!items || !items.length) { throw new Error('empty'); }
        return { ok: true, items: items.slice(0, lim), mode: typeof body.mode === 'string' ? body.mode : 'live', businessDate: body.businessDate || '' };
      }).catch(function () {
        return {
          ok: false, error: true, mode: 'starter',
          items: FALLBACK_STARTERS.slice(0, lim).map(function (t) { return { id: '', text: t, kind: 'starter', starter: true, grounded: false, reason: '通用起步', sourceRefs: [] }; })
        };
      });
    }
    return fetch(url, { method: 'GET', credentials: 'same-origin', headers: { 'Accept': 'application/json' }, cache: 'no-store' })
      .then(function (res) { if (!res || !res.ok) { throw new Error('http'); } return res.json(); })
      .then(function (body) {
        var items = validItems(body && body.items);
        if (!items || !items.length) { throw new Error('empty'); }
        return { ok: true, items: items.slice(0, lim), mode: typeof body.mode === 'string' ? body.mode : 'live', businessDate: body.businessDate || '' };
      })
      .catch(function () {
        return {
          ok: false, error: true, mode: 'starter',
          items: FALLBACK_STARTERS.slice(0, lim).map(function (t) { return { id: '', text: t, kind: 'starter', starter: true, grounded: false, reason: '通用起步', sourceRefs: [] }; })
        };
      });
  }
  try { window.__tmnQuickFetch = tmnQuickFetch; window.__tmnFallbackStarters = FALLBACK_STARTERS.slice(); window.__tmnCoolAdd = coolAdd; window.__tmnComposerPlaceholder = composerPlaceholderText; } catch (e) {}
  /* S6：TIPS 由 suggestions API 下发（状态型 pending/材料缺口 + 情境帮助型 attach/nomem）；失败返回空数组（不显示假提示）。 */
  function tmnTipsFetch() {
    /* tips 与快捷入口同为 surface=chat&limit=3：统一走 TomorrowAPI.get，避免同一 tick/短窗口重复请求。 */
    if (window.TomorrowAPI && typeof TomorrowAPI.get === 'function') {
      return Promise.resolve(TomorrowAPI.get(ENDPOINT + '?surface=chat&limit=3')).then(function (body) {
        return Array.isArray(body && body.tips) ? body.tips : [];
      }).catch(function () { return []; });
    }
    return fetch(ENDPOINT + '?surface=chat&limit=3', { method: 'GET', credentials: 'same-origin', headers: { 'Accept': 'application/json' }, cache: 'no-store' })
      .then(function (res) { if (!res || !res.ok) { throw new Error('http'); } return res.json(); })
      .then(function (body) { return Array.isArray(body && body.tips) ? body.tips : []; })
      .catch(function () { return []; });
  }
  try { window.__tmnTipsFetch = tmnTipsFetch; } catch (e) {}

  function init() {
    if (build()) {
      start();
      return;
    }
    /* 正常 defer 时 DOM 已就绪；极端情况下（脚本被提前/页面模板改动）短暂重试几次，不改变现有加载顺序 */
    var n = 0;
    retryTimer = setInterval(function () {
      n += 1;
      if (build()) {
        clearInterval(retryTimer); retryTimer = null;
        start();
      } else if (n >= 20) { clearInterval(retryTimer); retryTimer = null; }
    }, 250);
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
})();
