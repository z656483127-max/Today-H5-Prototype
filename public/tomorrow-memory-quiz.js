/* public/tomorrow-memory-quiz.js —— W4 今晚冲刺：记忆自测（5 题小测 · 对/不对 · 改/删入口）
   独立小文件（IIFE / 零 import / 零依赖 / ES5），自建底部浮层，不依赖外部库。
   只读：GET /api/tomorrow/memory?scope=global&limit=200（失败回退不带 limit 的同一接口）；绝不修改任何记忆。
   抽题：优先有 topic 的事实并打乱，最多 5 条；不足 5 条按实际条数；无数据/失败明确空态/重试，不拿别的凑数。
   「对」→ 下一题并 +1；「不对」→ 只记下（本次会话内存），显示「已记下；可去改/删」+ 去定位原记忆卡（滚动+展开+高亮），
   不写后端；结束给得分 + 再测一次 / 去改记忆；Esc 关闭、Tab 焦点圈定、关闭后焦点还给入口按钮。 */
(function () {
  'use strict';
  var MAX_Q = 5;
  var RETRY_DELAYS = [60, 140, 240, 380, 560, 800, 1100, 1500];
  var state = { run: 0, items: [], total: 0, idx: 0, correct: 0, wrong: [], phase: 'idle', feedback: false };
  var modal = null, sheet = null, body = null, opener = null;
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var ICON_CLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="4.5" width="14" height="16" rx="2.6"/><path d="M9 4.5V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 4v.5"/><path d="m8.6 12.2 2.2 2.2 4.4-4.5"/></svg>';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function clip(s, n) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s;
  }
  function you(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); }
  function toast(msg) {
    if (typeof window.showToast === 'function') { try { window.showToast(msg, 2200); return; } catch (e) {} }
    var old = document.getElementById('tmnToast');
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
    var el = document.createElement('div');
    el.id = 'tmnToast'; el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:70;max-width:86vw;padding:10px 14px;border-radius:12px;background:rgba(20,20,20,.9);color:#fff;font-size:14px;line-height:1.45;text-align:center';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2600);
  }

  /* ---------------- 入口按钮（记忆页 · 画像卡下方工具条；与分享按钮同一行，彼此独立 ensure） ---------------- */
  function ensureEntry() {
    var page = document.getElementById('page-memory');
    if (!page || document.getElementById('tmnQuizOpen')) { return; }
    var bar = document.getElementById('tmnMemBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'tmnMemBar'; bar.className = 'tmn-membar';
      bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', '记忆工具');
    }
    if (!bar.parentNode) {
      var prof = document.getElementById('memProfileCard');
      if (prof && prof.parentNode === page) { page.insertBefore(bar, prof); }
      else {
        var topics = document.getElementById('v4MemTopics');
        if (topics && topics.parentNode === page) { page.insertBefore(bar, topics); }
        else { page.insertBefore(bar, page.firstChild); }
      }
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'tmnQuizOpen';
    btn.className = 'tmn-mem-btn tmn-mem-btn--accent';
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-controls', 'tmnQuizModal');
    btn.innerHTML = ICON_CLIP + '<span>记忆自测</span>'; /* 静态文案 */
    bar.appendChild(btn);
  }

  /* ---------------- 数据：只读事实列表 ---------------- */
  function fetchFacts() {
    var api = window.TomorrowAPI;
    if (!api || typeof api.get !== 'function') { return Promise.resolve(null); }
    function get(path) {
      try { return Promise.resolve(api.get(path)).catch(function () { return null; }); } catch (e) { return Promise.resolve(null); }
    }
    return get('/api/tomorrow/memory?scope=global&limit=200').then(function (d) {
      if (d && Array.isArray(d.items)) { return d.items; }
      return get('/api/tomorrow/memory?scope=global').then(function (x) { return x && Array.isArray(x.items) ? x.items : null; });
    });
  }
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function pickQuestions(items) {
    var pool = [], seen = {};
    (items || []).forEach(function (f) {
      if (!f || typeof f.text !== 'string') { return; }
      if ((f.type || 'fact') === 'taboo') { return; } /* 禁忌不是「记着的事」，不拿来出题 */
      var text = you(f.text).trim();
      if (!text) { return; }
      var key = text.replace(/\s+/g, ' ');
      if (seen[key]) { return; }
      seen[key] = 1;
      pool.push({ id: String(f.factId || f.id || ''), text: text, topic: String(f.topic || '').trim() });
    });
    if (!pool.length) { return []; }
    var withTopic = shuffle(pool.filter(function (f) { return !!f.topic; }));
    var rest = shuffle(pool.filter(function (f) { return !f.topic; }));
    return withTopic.concat(rest).slice(0, MAX_Q);
  }

  /* ---------------- 浮层骨架 ---------------- */
  function ensureModal() {
    if (modal) { return modal; }
    modal = document.createElement('div');
    modal.id = 'tmnQuizModal';
    modal.className = 'tmn-modal';
    modal.hidden = true;
    modal.innerHTML = '<div class="tmn-backdrop" data-tmn-close></div>' +
      '<div class="tmn-sheet" role="dialog" aria-modal="true" aria-labelledby="tmnQuizTitle" aria-describedby="tmnQuizDesc" tabindex="-1">' +
        '<div class="tmn-sheet-head"><div><p class="tmn-kicker">记忆自测</p><h2 id="tmnQuizTitle">它真的记得吗？</h2>' +
          '<p id="tmnQuizDesc" class="tmn-sr-only">从记忆里随机抽几件事，看看它记得对不对。只做自测，不会修改任何记忆。</p></div>' +
          '<button type="button" class="tmn-x" data-tmn-close aria-label="关闭记忆自测">×</button></div>' +
        '<div class="tmn-quiz-body" id="tmnQuizBody" aria-live="polite"></div>' +
      '</div>';
    document.body.appendChild(modal);
    sheet = modal.querySelector('.tmn-sheet');
    body = modal.querySelector('#tmnQuizBody');
    modal.addEventListener('click', onModalClick);
    return modal;
  }

  function focusSoon(selector) {
    setTimeout(function () {
      if (!modal || modal.hidden || !body) { return; }
      var el = selector ? body.querySelector(selector) : null;
      if (!el) { return; }
      try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    }, 30);
  }
  function lockBackground(on) {
    var app = document.getElementById('app');
    if (on) {
      document.documentElement.classList.add('tmn-modal-open');
      if (app) { try { app.setAttribute('inert', ''); } catch (e) {} app.setAttribute('aria-hidden', 'true'); }
    } else {
      document.documentElement.classList.remove('tmn-modal-open');
      if (app) { try { app.removeAttribute('inert'); } catch (e2) {} app.removeAttribute('aria-hidden'); }
    }
  }
  function focusables() {
    if (!sheet) { return []; }
    var nodes = $$('button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])', sheet);
    return nodes.filter(function (el) { return el.getClientRects().length > 0; });
  }
  function onKeydown(e) {
    if (!modal || modal.hidden) { return; }
    var key = e.key || '';
    if (key === 'Escape' || key === 'Esc') {
      e.preventDefault();
      if (e.stopPropagation) { e.stopPropagation(); }
      closeQuiz(true);
      return;
    }
    if (key === 'Tab') {
      var list = focusables();
      if (!list.length) { e.preventDefault(); try { sheet.focus(); } catch (err) {} return; }
      var first = list[0], last = list[list.length - 1], active = document.activeElement;
      var idx = list.indexOf(active);
      if (idx === -1) {
        e.preventDefault();
        try { (e.shiftKey ? last : first).focus(); } catch (err2) {}
      } else if (!e.shiftKey && active === last) {
        e.preventDefault(); try { first.focus(); } catch (err3) {}
      } else if (e.shiftKey && active === first) {
        e.preventDefault(); try { last.focus(); } catch (err4) {}
      }
    }
  }
  function openQuiz() {
    ensureModal();
    if (!modal.hidden) { return; }
    opener = document.activeElement && document.activeElement.focus ? document.activeElement : document.getElementById('tmnQuizOpen');
    modal.hidden = false;
    lockBackground(true);
    document.addEventListener('keydown', onKeydown, true);
    try { sheet.focus({ preventScroll: true }); } catch (e) { try { sheet.focus(); } catch (e2) {} }
    startQuiz();
  }
  function closeQuiz(restoreFocus) {
    if (!modal || modal.hidden) { return; }
    state.run += 1; /* 让在途请求的结果作废 */
    modal.hidden = true;
    lockBackground(false);
    document.removeEventListener('keydown', onKeydown, true);
    if (restoreFocus !== false) {
      var target = (opener && opener.isConnected !== false && opener.focus) ? opener : document.getElementById('tmnQuizOpen');
      if (target) { try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) {} } }
    }
  }

  /* ---------------- 状态渲染 ---------------- */
  function paintLoading() {
    body.innerHTML = '<div class="tmn-loading" role="status"><span class="tmn-spin" aria-hidden="true"></span><span>正在翻它的记忆…</span></div>';
  }
  function paintError() {
    body.innerHTML = '<div class="tmn-state" role="alert">' +
      '<div class="tmn-state-ic" aria-hidden="true">!</div>' +
      '<h3>记忆暂时没取到</h3>' +
      '<p>网络或服务暂时不可用，现在出不了题——不拿别的东西凑数。稍后再试一次。</p>' +
      '<div class="tmn-state-acts"><button type="button" class="tmn-btn tmn-btn--primary" data-tmn-act="retry">再试一次</button>' +
      '<button type="button" class="tmn-btn tmn-btn--ghost" data-tmn-close>先不测了</button></div></div>';
    body.scrollTop = 0;
    focusSoon('[data-tmn-act="retry"]');
  }
  function paintEmpty() {
    body.innerHTML = '<div class="tmn-state">' +
      '<div class="tmn-state-ic" aria-hidden="true">∅</div>' +
      '<h3>还没有可以自测的记忆</h3>' +
      '<p>记忆里还没有事实（禁忌内容不参与自测）。先去对话里记几件事，或在记忆页下面手动加一条，再回来测。</p>' +
      '<div class="tmn-state-acts"><button type="button" class="tmn-btn tmn-btn--primary" data-tmn-act="retry">再试一次</button>' +
      '<button type="button" class="tmn-btn tmn-btn--ghost" data-tmn-close>知道了</button></div></div>';
    body.scrollTop = 0;
    focusSoon('[data-tmn-act="retry"]');
  }
  function paintQuestion() {
    if (state.idx >= state.total) { state.phase = 'result'; paintResult(); return; }
    var cur = state.items[state.idx];
    if (!cur) { state.phase = 'error'; paintError(); return; }
    var pct = Math.round(((state.idx + 1) / state.total) * 100);
    var head = '<div class="tmn-q-kicker"><span>第 ' + (state.idx + 1) + ' / ' + state.total + ' 题</span><span>记忆自测</span></div>' +
      '<div class="tmn-prog" role="progressbar" aria-label="自测进度" aria-valuemin="0" aria-valuemax="' + state.total + '" aria-valuenow="' + (state.idx + 1) + '"><i style="width:' + pct + '%"></i></div>' +
      '<p class="tmn-q-lead">它记得：</p>' +
      '<p class="tmn-fact">「' + esc(cur.text) + '」</p>' +
      '<p class="tmn-q-ask">——对吗？</p>';
    if (!state.feedback) {
      body.innerHTML = head +
        '<div class="tmn-ans-row">' +
          '<button type="button" class="tmn-ans tmn-ans-yes" data-tmn-act="yes">对</button>' +
          '<button type="button" class="tmn-ans tmn-ans-no" data-tmn-act="no">不对</button>' +
        '</div>' +
        '<div class="tmn-q-foot"><button type="button" class="tmn-link" data-tmn-act="edit-now">改一下</button></div>';
      body.scrollTop = 0;
      focusSoon('[data-tmn-act="yes"]');
    } else {
      body.innerHTML = head +
        '<div class="tmn-feedback" role="status">' +
          '<p class="tmn-feedback-t"><b>已记下</b>；可去改/删。</p>' +
          '<p class="tmn-feedback-sub">这条它可能记岔了。去记忆里更正或删除，再回来重测。</p>' +
          '<div class="tmn-feedback-acts">' +
            '<button type="button" class="tmn-btn tmn-btn--primary" data-tmn-act="goto" data-fact-id="' + esc(cur.id) + '">去改这条</button>' +
            '<button type="button" class="tmn-btn" data-tmn-act="next">下一题</button>' +
          '</div>' +
        '</div>';
      body.scrollTop = 0;
      focusSoon('[data-tmn-act="goto"]');
    }
  }
  function paintResult() {
    var total = state.total;
    var correct = state.correct;
    var wrong = state.wrong.slice();
    var allRight = wrong.length === 0;
    var title = '它记得 ' + correct + '/' + total;
    var sub = allRight ? ('全都对，这 ' + total + ' 件事它都记着。') : (correct + '/' + total + '，还有 ' + wrong.length + ' 条要改。');
    var wrongHtml = '';
    if (wrong.length) {
      wrongHtml = '<div class="tmn-wrong"><p class="tmn-wrong-h">需要改的（' + wrong.length + ' 条）· 点一条去记忆里改/删</p><ul class="tmn-wrong-list">' +
        wrong.map(function (w) {
          return '<li><button type="button" class="tmn-wrong-item" data-tmn-act="goto" data-fact-id="' + esc(w.id) + '">' +
            '<span class="tmn-wrong-t">' + esc(clip(w.text, 60)) + '</span><span class="tmn-wrong-go">去改</span></button></li>';
        }).join('') + '</ul></div>';
    }
    body.innerHTML = '<div class="tmn-result">' +
      '<div class="tmn-result-badge" aria-hidden="true">' + (allRight ? '✓' : '↻') + '</div>' +
      '<h3 class="tmn-result-title" id="tmnResultTitle" tabindex="-1">' + esc(title) + '</h3>' +
      '<p class="tmn-result-sub">' + esc(sub) + '</p>' +
      wrongHtml +
      '<div class="tmn-result-acts">' +
        '<button type="button" class="tmn-btn' + (allRight ? ' tmn-btn--primary' : '') + '" data-tmn-act="restart">再测一次</button>' +
        '<button type="button" class="tmn-btn' + (!allRight ? ' tmn-btn--primary' : '') + '" data-tmn-act="fix">去改记忆</button>' +
      '</div></div>';
    body.scrollTop = 0;
    focusSoon('#tmnResultTitle');
  }

  /* ---------------- 作答流程 ---------------- */
  function startQuiz() {
    state.run += 1;
    var run = state.run;
    state.items = []; state.total = 0; state.idx = 0; state.correct = 0; state.wrong = []; state.feedback = false; state.phase = 'loading';
    paintLoading();
    fetchFacts().then(function (items) {
      if (run !== state.run || !modal || modal.hidden) { return; }
      if (items === null) { state.phase = 'error'; paintError(); return; }
      var picked = pickQuestions(items);
      if (!picked.length) { state.phase = 'empty'; paintEmpty(); return; }
      state.items = picked; state.total = picked.length; state.idx = 0; state.correct = 0; state.wrong = []; state.feedback = false; state.phase = 'question';
      paintQuestion();
    }).catch(function () {
      if (run === state.run && modal && !modal.hidden) { state.phase = 'error'; paintError(); }
    });
  }
  function advance() {
    state.idx += 1;
    state.feedback = false;
    if (state.idx >= state.total) { state.phase = 'result'; paintResult(); } else { paintQuestion(); }
  }
  function answerYes() {
    if (state.phase !== 'question' || state.feedback) { return; }
    state.correct += 1;
    advance();
  }
  function answerNo() {
    if (state.phase !== 'question' || state.feedback) { return; }
    var cur = state.items[state.idx];
    if (cur) { state.wrong.push(cur); }
    state.feedback = true;
    paintQuestion();
  }
  function nextQuestion() {
    if (state.phase !== 'question' || !state.feedback) { return; }
    advance();
  }
  function editNow() {
    if (state.phase !== 'question' || state.feedback) { return; }
    var cur = state.items[state.idx];
    if (cur) { state.wrong.push(cur); }
    closeQuiz(false);
    revealFact(cur && cur.id);
  }
  function goFix() {
    var wrong = state.wrong.slice();
    closeQuiz(false);
    if (wrong.length && wrong[0].id) { revealFact(wrong[0].id); }
    else { goMemoryPage(); setTimeout(function () { if (isMemoryActive()) { scrollFacts(); } }, 140); }
  }
  function onModalClick(e) {
    var t = e.target;
    if (!t || !t.closest) { return; }
    if (t === modal || t.classList.contains('tmn-backdrop')) { closeQuiz(true); return; }
    if (t.closest('[data-tmn-close]')) { closeQuiz(true); return; }
    var b = t.closest('[data-tmn-act]');
    if (!b || !modal.contains(b)) { return; }
    var act = b.getAttribute('data-tmn-act');
    if (act === 'yes') { answerYes(); }
    else if (act === 'no') { answerNo(); }
    else if (act === 'next') { nextQuestion(); }
    else if (act === 'edit-now') { editNow(); }
    else if (act === 'goto') { var id = b.getAttribute('data-fact-id') || ''; closeQuiz(false); revealFact(id); }
    else if (act === 'retry' || act === 'restart') { startQuiz(); }
    else if (act === 'fix') { goFix(); }
  }

  /* ---------------- 去记忆里定位原卡（滚动 + 展开 + 高亮 + 聚焦「更正」按钮；不修改数据） ---------------- */
  function isMemoryActive() {
    var pg = document.getElementById('page-memory');
    return !!(pg && pg.classList.contains('active'));
  }
  function goMemoryPage() {
    if (isMemoryActive()) { return; }
    if (typeof window.goTab === 'function') { try { window.goTab('memory'); return; } catch (e) {} }
    var tab = document.querySelector('.tab[data-tab="memory"]') || document.querySelector('[data-nav="memory"]');
    if (tab) { try { tab.click(); } catch (e2) {} }
  }
  function scrollFacts() {
    var target = document.getElementById('memFactsCard') || document.getElementById('factList');
    if (target && target.scrollIntoView) {
      try { target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); } catch (e) { try { target.scrollIntoView(); } catch (e2) {} }
    }
  }
  function findRow(factId) {
    if (!factId) { return null; }
    var rows = $$('#factList .mem-item[data-fact-id]');
    for (var i = 0; i < rows.length; i++) { if (rows[i].getAttribute('data-fact-id') === factId) { return rows[i]; } }
    return null;
  }
  /* 目标卡可能被来源筛选/主题筛选/次级视图藏起来：恢复「全部」并清掉主题筛选（只动筛选，不动数据） */
  function ensureFilterFor(factId) {
    var list = document.getElementById('factList');
    if (list && !list.classList.contains('mem-grid')) {
      var back = document.querySelector('#memFilterNote .mem-filter-back');
      if (back) { try { back.click(); } catch (e0) {} return; }
    }
    var onSrc = document.querySelector('#memSourceTabs [data-mem-src].on');
    if (onSrc && onSrc.getAttribute('data-mem-src') !== '全部') {
      var all = document.querySelector('#memSourceTabs [data-mem-src="全部"]');
      if (all) { try { all.click(); } catch (e1) {} }
      return;
    }
    var row = findRow(factId);
    if (row && row.hidden) {
      var onChip = document.querySelector('#v4MemTopics [data-topic].on');
      if (onChip) { try { onChip.click(); } catch (e2) {} }
      row = findRow(factId);
      if (row && row.hidden) { row.hidden = false; }
    }
  }
  function applyRow(row, recheck) {
    var wasOpen = row.classList.contains('open');
    if (!wasOpen) {
      row.classList.add('open');
      row.setAttribute('aria-expanded', 'true');
    }
    if (!row.classList.contains('tmn-quiz-hit')) { row.classList.add('tmn-quiz-hit'); }
    clearTimeout(row._tmnHitTimer);
    row._tmnHitTimer = setTimeout(function () { row.classList.remove('tmn-quiz-hit'); }, 3800);
    var rect = row.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    var inView = rect.top >= 56 && rect.bottom <= vh - 82;
    /* 同一张卡正在平滑滚动中（重查在 480ms/1400ms 回来）不要重复触发 scrollIntoView，
       否则每次重查都重启滚动动画，长列表里会迟迟滚不到；只有首次、重渲染后或确实不在视口且不在滚动中才滚。 */
    var justScrolled = !!row._tmnScrolledAt && (Date.now() - row._tmnScrolledAt < 1800);
    if (!recheck || !wasOpen || (!inView && !justScrolled)) {
      row._tmnScrolledAt = Date.now();
      try { row.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' }); } catch (e) { try { row.scrollIntoView(); } catch (e2) {} }
    }
    var ae = document.activeElement;
    var safeToFocus = !ae || ae === document.body || ae === document.documentElement || (modal && modal.contains(ae));
    var fix = row.querySelector('[data-fix]');
    if (fix && safeToFocus) {
      try { fix.focus({ preventScroll: true }); } catch (e3) { try { fix.focus(); } catch (e4) {} }
    }
    return wasOpen;
  }
  function revealFact(factId) {
    closeQuiz(false);
    goMemoryPage();
    if (!factId) {
      /* 没有 id（极旧数据/本地事实）：至少把记忆列表滚到眼前 */
      setTimeout(function () { if (isMemoryActive()) { scrollFacts(); } }, 140);
      return;
    }
    var tries = 0, found = false, rechecks = 0;
    function locate() {
      if (!isMemoryActive()) { return; } /* 用户切走了：不再拉回、不抢焦点 */
      ensureFilterFor(factId);
      var row = findRow(factId);
      if (!row) {
        if (tries < RETRY_DELAYS.length) { var d = RETRY_DELAYS[tries]; tries += 1; setTimeout(locate, d); return; }
        if (!found) { toast('这条记忆可能刚被改过或删掉了，去记忆列表里看看'); scrollFacts(); }
        return;
      }
      found = true;
      applyRow(row, rechecks > 0);
      recheck();
    }
    function recheck() {
      if (rechecks >= 2 || !isMemoryActive()) { return; }
      rechecks += 1;
      var wait = rechecks === 1 ? 480 : 900;
      setTimeout(function () {
        if (!isMemoryActive()) { return; }
        var r = findRow(factId);
        if (!r) { locate(); return; } /* 正在重渲染：等它回来再补开/补高亮 */
        applyRow(r, true);
        recheck();
      }, wait);
    }
    setTimeout(locate, 40);
  }

  /* ---------------- 事件绑定（入口按钮用委托：脚本晚于按钮生成也不丢） ---------------- */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) { return; }
    if (t.closest('#tmnQuizOpen')) { openQuiz(); }
  });

  function init() {
    ensureEntry();
    if (typeof MutationObserver === 'function') {
      var pg = document.getElementById('page-memory');
      if (pg) { new MutationObserver(function () { ensureEntry(); }).observe(pg, { childList: true }); }
    }
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
})();
