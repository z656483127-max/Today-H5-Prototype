/* public/qa/qa-card.js —— QA 卡 v2 问答卡（任务卡 11b · QA-ANSWER-PROTOCOL-20261206 第六节）。
   独立文件：tomorrow.html 只替换 renderClarifyAsks 的调用点（钩子）+ turn.started 桥一行。
   行为口径：
   - 1 题直接显示；2–3 题分页（上一题/下一题，最后一页"提交"）；
   - 每题下方永远有"其他"输入框（≤500 字计数，select/multi 才有；text/time 用主输入框）；
   - 底部永远有"跳过"；
   - 提交：先拼可读文本走现有发送流程 → turn.started 拿 userMessageId → POST /api/tomorrow/asks/{askId}/answer；
     结构化回传失败不影响对话（console 记录 + 卡片显示"已发送，结构化记录失败"）；
   - 已答/跳过/过期 → 只读并显示状态；刷新后 GET /api/tomorrow/asks 恢复（pending 仍可答）。
   纯逻辑挂 window.__qaCard._pure（buildReadableText/pageCount/canSubmit），静态测试注入假 window 抽验。 */
(function () {
  'use strict';

  var OTHER_MAX = 500;
  var ANSWER_PATH = '/api/tomorrow/asks/';

  /* ---------- 纯逻辑（可抽离单测） ---------- */

  // 与服务端 answerTextOf 同一拼法（server/tomorrow/application/askUser.js）。
  function buildReadableText(ask, answers) {
    var questions = (ask && Array.isArray(ask.questions)) ? ask.questions : [];
    var byQid = {};
    questions.forEach(function (q) { byQid[q.qid] = q; });
    var parts = [];
    (Array.isArray(answers) ? answers : []).forEach(function (a) {
      if (!a || typeof a !== 'object') return;
      var q = byQid[a.qid];
      if (!q) return;
      var body = '';
      if (q.type === 'select' || q.type === 'multi') {
        var labels = (Array.isArray(a.optionIds) ? a.optionIds : []).map(function (id) {
          var o = (Array.isArray(q.options) ? q.options : []).filter(function (x) { return x.id === id; })[0];
          return o ? o.label : id;
        });
        if (labels.length) body = labels.join('、');
        if (typeof a.other === 'string' && a.other) body = body ? body + '；其他：' + a.other : '其他：' + a.other;
      } else if (q.type === 'text' && typeof a.text === 'string') {
        body = a.text;
      } else if (q.type === 'time' && typeof a.time === 'string') {
        body = a.time;
      } else if (typeof a.other === 'string' && a.other) {
        body = a.other;
      }
      if (!body) return;
      // 标题自带问号（如"想几点提醒你？"）不重复追加。
      var mark = /[？?]$/.test(q.title) ? '' : '？';
      parts.push(q.title + mark + body);
    });
    return parts.join('；');
  }

  function pageCount(ask) {
    return (ask && Array.isArray(ask.questions)) ? ask.questions.length : 0;
  }

  // 当前页是否已答（决定"下一题/提交"可用性）。
  function canSubmit(state, ask, page) {
    var q = (ask && Array.isArray(ask.questions)) ? ask.questions[page] : null;
    if (!q) return false;
    var a = state.answers[q.qid] || {};
    if (q.type === 'text') return !!(typeof a.text === 'string' && a.text.trim());
    if (q.type === 'time') return !!(typeof a.time === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(a.time));
    return !!((Array.isArray(a.optionIds) && a.optionIds.length) || (typeof a.other === 'string' && !!a.other.trim()));
  }

  /* ---------- 浏览器接线 ---------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function ensureStyle() {
    try {
      if (document.head && !document.getElementById('qa-card-css')) {
        var style = document.createElement('style');
        style.id = 'qa-card-css';
        style.textContent = '' +
          '.qa-card{margin:10px 2px;border:1px solid var(--line,rgba(120,130,150,.28));border-radius:14px;background:var(--card,#fff);padding:12px 14px;font-size:14px;line-height:1.5}' +
          '[data-effective="dark"] .qa-card{background:#23252b;border-color:rgba(255,255,255,.14)}' +
          '.qa-card .qc-head{display:flex;align-items:center;gap:8px;font-weight:600;margin-bottom:8px}' +
          '.qa-card .qc-icon{width:22px;height:22px;border-radius:50%;background:#e8edff;color:#4a5fd7;display:inline-flex;align-items:center;justify-content:center;font-weight:700}' +
          '.qa-card .qc-progress{margin-left:auto;color:#6b7280;font-size:12px}' +
          '.qa-card .qc-q{margin:6px 0 10px;font-weight:600}' +
          '.qa-card .qc-opts{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}' +
          '.qa-card .qc-opt{border:1px solid var(--line,rgba(120,130,150,.28));background:transparent;border-radius:10px;padding:7px 12px;min-height:44px;font-size:14px;cursor:pointer;color:var(--text,#1c1c1e)}' +
          '.qa-card .qc-opt.on{background:#e8edff;border-color:#4a5fd7;color:#26337f}' +
          '.qa-card .qc-other{width:100%;box-sizing:border-box;border:1px solid var(--line,rgba(120,130,150,.28));border-radius:10px;padding:8px;font-size:14px;background:transparent;color:var(--text,#1c1c1e);resize:vertical;min-height:44px}' +
          '.qa-card .qc-other::placeholder{color:#6b7280;opacity:1}' +
          '.qa-card .qc-count{display:block;text-align:right;color:#6b7280;font-size:11px;margin-top:2px}' +
          '.qa-card .qc-foot{display:flex;gap:8px;margin-top:10px;align-items:center}' +
          '.qa-card .qc-btn{border:1px solid var(--line,rgba(120,130,150,.28));background:transparent;border-radius:10px;padding:7px 14px;min-height:44px;font-size:14px;cursor:pointer;color:var(--text,#1c1c1e)}' +
          '.qa-card .qc-btn.primary{background:#4a5fd7;border-color:#4a5fd7;color:#fff}' +
          '.qa-card .qc-btn:disabled{opacity:.4;cursor:default}' +
          '.qa-card .qc-status{color:#52525b;font-size:12px;margin-top:8px}' +
          '.qa-card.readonly .qc-opt,.qa-card.readonly .qc-other,.qa-card.readonly .qc-btn{cursor:default}' +
          '.qa-card.readonly .qc-opt.on{background:#eef0f5;border-color:#c3c8d4;color:#5a5f6b}';
        document.head.appendChild(style);
      }
    } catch (e) {}
  }

  var cards = {};      // askId -> { el, statusEl, state, page, done }
  var pending = null;  // { askId, answers, messageId:null, sent:false }

  // 刷新后的 DOM 快照里只有卡、没有 JS 状态（监听/样式都丢）：按 data-ask-id 找回快照卡。
  function snapshotCardOf(askId) {
    if (!askId || typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null;
    var all = document.querySelectorAll('.qa-card');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var id = el && ((el.dataset && el.dataset.askId) || (el.getAttribute && el.getAttribute('data-ask-id')));
      if (id === askId) return el;
    }
    return null;
  }

  function statusOf(askId, text, done) {
    var c = cards[askId];
    if (!c) {
      var snap = snapshotCardOf(askId);
      if (!snap) return;
      c = cards[askId] = { el: snap, statusEl: snap.querySelector('.qc-status'), state: { answers: {} }, page: 0, done: false };
    }
    var hadFocus = !!(c.el && typeof c.el.contains === 'function' && document.activeElement && c.el.contains(document.activeElement));
    if (done) {
      c.done = true;
      if (c.el) c.el.classList.add('readonly');
      disableInputs(c.el);
    }
    if (c.statusEl) c.statusEl.textContent = text;
    /* 只读后原按钮会被禁用/移除；焦点在卡里时交给状态行（role=status），别掉回 body */
    if (hadFocus && c.statusEl && typeof c.statusEl.focus === 'function') {
      try { c.statusEl.setAttribute('tabindex', '-1'); c.statusEl.focus(); } catch (e) {}
    }
  }

  function disableInputs(el) {
    if (!el) return;
    el.querySelectorAll('button,textarea,input').forEach(function (n) { n.disabled = true; });
  }

  async function fetchToken() {
    try {
      var res = await fetch('/api/tomorrow/session', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
      if (res && res.ok) {
        var j = await res.json().catch(function () { return null; });
        return (j && j.token) || null;
      }
    } catch (e) {}
    return null;
  }

  async function postAnswer(askId, body) {
    try {
      var token = await fetchToken();
      var headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };
      if (token) headers['x-p5-session'] = token;
      var res = await fetch(ANSWER_PATH + encodeURIComponent(askId) + '/answer', {
        method: 'POST', credentials: 'same-origin', headers: headers, body: JSON.stringify(body),
      });
      if (res && res.ok) return { ok: true, data: await res.json().catch(function () { return {}; }) };
      return { ok: false, status: res ? res.status : 0 };
    } catch (e) {
      return { ok: false, status: 0, error: String((e && e.message) || e) };
    }
  }

  // 提交：先拼可读文本走现有发送流程（composer 表单提交），再等 turn.started 拿 userMessageId。
  function submitAnswers(askId, data, env) {
    var state = (cards[askId] && cards[askId].state) || { answers: {} };
    var answers = collectAnswers(data, state);
    if (!answers.length) { env.toast('先选一个或填一下'); return; }
    var text = buildReadableText(data, answers);
    var form = typeof document !== 'undefined' ? document.getElementById('composer') : null;
    var input = typeof document !== 'undefined' ? document.getElementById('composerInput') : null;
    if (!form || !input) { env.toast('输入框还没就绪'); return; }
    // pending 先于提交登记（cc 2026-12-06）：页面的发送入口据 isAnswerText 把这条答复固定走聊天（不进"整理成任务"），
    // 否则"1. …\n2. …"的可读答复会被意图路由当成清单 → /plan，永远等不到 turn.started，结构化答案丢失（真机实测）。
    if (askId) {
      pending = { askId: askId, answers: answers, messageId: null, sent: false, text: text };
      statusOf(askId, '已发送，等待结构化回执…', false);
      // 兜底：20 秒内没拿到 turn.started（网络/路由异常）→ 不带 messageId 直接回传（服务端 messageId 可为 null）
      var mine = pending;
      setTimeout(function () { if (pending === mine && !mine.sent) onTurnStarted({ userMessageId: null, fallback: true }); }, 20000);
    }
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.requestSubmit();
  }

  // 发送入口询问：这条文本是不是问答卡刚提交的可读答复（是 → 走聊天，不走整理成任务）。
  function isAnswerText(text) {
    return !!(pending && !pending.sent && typeof text === 'string' && text.trim() === String(pending.text || '').trim());
  }

  function collectAnswers(data, state) {
    var out = [];
    (data.questions || []).forEach(function (q) {
      var a = state.answers[q.qid] || {};
      if (q.type === 'text') { if (typeof a.text === 'string' && a.text.trim()) out.push({ qid: q.qid, optionIds: [], other: null, text: a.text.trim(), time: null }); return; }
      if (q.type === 'time') { if (typeof a.time === 'string' && a.time) out.push({ qid: q.qid, optionIds: [], other: null, text: null, time: a.time }); return; }
      var ids = Array.isArray(a.optionIds) ? a.optionIds : [];
      var other = typeof a.other === 'string' && a.other.trim() ? a.other.trim() : null;
      if (ids.length || other) out.push({ qid: q.qid, optionIds: ids, other: other, text: null, time: null });
    });
    return out;
  }

  // turn.started 桥：拿到本条用户消息的 messageId 后回传结构化答案（协议第四节 ①）。
  function onTurnStarted(data) {
    if (!pending || pending.sent || !data || (!data.userMessageId && !data.fallback)) return;
    pending.sent = true;
    pending.messageId = data.userMessageId || null;
    var askId = pending.askId;
    var body = { skipped: false, messageId: data.userMessageId || null, answers: pending.answers };
    pending = null;
    postAnswer(askId, body).then(function (r) {
      if (r && r.ok) { statusOf(askId, '已回答', true); }
      else {
        try { console.warn('[qa-card] answer failed', r); } catch (e) {}
        statusOf(askId, '已发送，结构化记录失败', false);
      }
    });
  }

  function skipAsk(askId) {
    postAnswer(askId, { skipped: true }).then(function (r) {
      if (r && r.ok) { statusOf(askId, '已跳过', true); }
      else {
        try { console.warn('[qa-card] skip failed', r); } catch (e) {}
      }
    });
  }

  /* ---------- 渲染 ---------- */

  function questionNodes(q, state, onUpdate) {
    var frag = document.createDocumentFragment();
    function countNode(value) {
      var count = document.createElement('span');
      count.className = 'qc-count';
      count.id = 'qc-count-' + String(q.qid || 'q');
      count.textContent = String(value || '').length + '/' + OTHER_MAX;
      return count;
    }
    if (q.type === 'select' || q.type === 'multi') {
      var opts = document.createElement('div');
      opts.className = 'qc-opts';
      opts.setAttribute('role', 'group');
      opts.setAttribute('aria-label', q.title || '选项');
      (Array.isArray(q.options) ? q.options : []).forEach(function (o) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'qc-opt';
        btn.textContent = o.label;
        btn.dataset.optId = o.id;
        var ids = state.answer.optionIds;
        var selected = ids.indexOf(o.id) >= 0;
        if (selected) btn.classList.add('on');
        btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
        btn.addEventListener('click', function () {
          var cur = state.answer.optionIds;
          if (q.type === 'select') {
            state.answer.optionIds = cur.indexOf(o.id) >= 0 ? [] : [o.id];
            opts.querySelectorAll('.qc-opt').forEach(function (x) { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
            if (state.answer.optionIds.length) { btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true'); }
          } else {
            state.answer.optionIds = cur.indexOf(o.id) >= 0 ? cur.filter(function (x) { return x !== o.id; }) : cur.concat([o.id]);
            var on = state.answer.optionIds.indexOf(o.id) >= 0;
            btn.classList.toggle('on', on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
          }
          onUpdate();
        });
        opts.appendChild(btn);
      });
      frag.appendChild(opts);
      var other = document.createElement('textarea');
      other.className = 'qc-other';
      other.placeholder = '其他（自己写，最多 ' + OTHER_MAX + ' 字）';
      other.maxLength = OTHER_MAX;
      other.value = state.answer.other || '';
      other.setAttribute('aria-label', (q.title || '其他答案') + '：其他答案，最多 ' + OTHER_MAX + ' 字');
      var otherCount = countNode(state.answer.other || '');
      other.setAttribute('aria-describedby', otherCount.id);
      other.addEventListener('input', function () { state.answer.other = other.value; otherCount.textContent = other.value.length + '/' + OTHER_MAX; onUpdate(); });
      frag.appendChild(other);
      frag.appendChild(otherCount);
    } else if (q.type === 'text') {
      var text = document.createElement('textarea');
      text.className = 'qc-other';
      text.placeholder = '直接回答（最多 ' + OTHER_MAX + ' 字）';
      text.maxLength = OTHER_MAX;
      text.value = state.answer.text || '';
      text.setAttribute('aria-label', (q.title || '回答') + '，最多 ' + OTHER_MAX + ' 字');
      var textCount = countNode(state.answer.text || '');
      text.setAttribute('aria-describedby', textCount.id);
      text.addEventListener('input', function () { state.answer.text = text.value; textCount.textContent = text.value.length + '/' + OTHER_MAX; onUpdate(); });
      frag.appendChild(text);
      frag.appendChild(textCount);
    } else if (q.type === 'time') {
      var time = document.createElement('input');
      time.className = 'qc-other';
      time.type = 'text';
      time.placeholder = '例如 2026-12-07T08:00（ISO 时间）';
      time.value = state.answer.time || '';
      time.setAttribute('aria-label', (q.title || '时间') + '，例如 2026-12-07T08:00');
      time.addEventListener('input', function () { state.answer.time = time.value; onUpdate(); });
      frag.appendChild(time);
    }
    return frag;
  }

  function renderCard(host, data, env) {
    ensureStyle();
    var old = document.getElementById('qaCardV2');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var card = document.createElement('div');
    card.className = 'qa-card';
    card.id = 'qaCardV2';
    card.dataset.askId = data.askId || '';
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', '问答卡');
    var questions = data.questions || [];
    var state = { answers: {}, page: 0 };
    questions.forEach(function (q) {
      state.answers[q.qid] = { optionIds: [], other: '', text: '', time: '' };
    });
    var cardState = { el: card, statusEl: null, state: state, page: 0, done: false };
    if (data.askId) cards[data.askId] = cardState;

    var head = document.createElement('div');
    head.className = 'qc-head';
    head.innerHTML = '<span class="qc-icon" aria-hidden="true">?</span>先问 ' + questions.length + ' 件事，答完我就动手<span class="qc-progress">进度 1/' + questions.length + '</span>';
    card.appendChild(head);

    var body = document.createElement('div');
    body.className = 'qc-body';
    card.appendChild(body);

    var foot = document.createElement('div');
    foot.className = 'qc-foot';
    var prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'qc-btn';
    prevBtn.textContent = '上一题';
    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'qc-btn primary';
    nextBtn.textContent = questions.length > 1 ? '下一题' : '提交';
    var skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'qc-btn';
    skipBtn.textContent = (data.skipLabel || '跳过');
    foot.appendChild(prevBtn);
    foot.appendChild(nextBtn);
    foot.appendChild(skipBtn);
    card.appendChild(foot);

    var statusEl = document.createElement('div');
    statusEl.className = 'qc-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    card.appendChild(statusEl);
    cardState.statusEl = statusEl;

    function draw(focusQuestion) {
      var q = questions[state.page];
      body.innerHTML = '';
      var qTitle = document.createElement('div');
      qTitle.className = 'qc-q';
      qTitle.id = 'qa-q-' + state.page;
      qTitle.tabIndex = -1;
      qTitle.innerHTML = '<b aria-hidden="true">' + (state.page + 1) + '.</b> ' + esc(q.title);
      body.setAttribute('role', 'group');
      body.setAttribute('aria-labelledby', qTitle.id);
      body.appendChild(qTitle);
      body.appendChild(questionNodes(q, { answer: state.answers[q.qid] }, updateButtons));
      updateButtons();
      if (focusQuestion) { try { qTitle.focus(); } catch (e) {} }
    }
    function updateButtons() {
      head.querySelector('.qc-progress').textContent = '进度 ' + (state.page + 1) + '/' + questions.length;
      prevBtn.disabled = state.page === 0 || cardState.done;
      nextBtn.textContent = state.page < questions.length - 1 ? '下一题' : '提交'; // 最后一页显示"提交"（此前恒为"下一题"）
      nextBtn.disabled = !canSubmit(state, data, state.page) || cardState.done;
      skipBtn.disabled = cardState.done;
    }

    prevBtn.addEventListener('click', function () { if (state.page > 0) { state.page -= 1; draw(true); } });
    nextBtn.addEventListener('click', function () {
      if (state.page < questions.length - 1) { state.page += 1; draw(true); }
      else submitAnswers(data.askId, data, env);
    });
    skipBtn.addEventListener('click', function () { if (data.askId) skipAsk(data.askId); });
    draw(false);

    host.appendChild(card);
    if (env.scrollDrawer) env.scrollDrawer();
    return card;
  }

  function render(data, bubble, env) {
    env = env || {};
    if (typeof env.toast !== 'function') env.toast = function () {};
    if (typeof env.scrollDrawer !== 'function') {
      env.scrollDrawer = (typeof scrollDrawer === 'function') ? scrollDrawer : function () {};
    }
    var host = (bubble && bubble.wrap) ? bubble.wrap : (typeof document !== 'undefined' ? document.getElementById('chatBody') : null);
    if (!host) return null;
    return renderCard(host, data, env);
  }

  // 刷新后恢复：answered/skipped/expired → 只读状态；pending → 仍可答（快照里的死卡原地重建，别直接 return）。
  async function restore(conversationId) {
    ensureStyle(); /* 快照里的卡没有样式：恢复入口无条件先注入（xv6-mobile-ux ①） */
    try {
      var id = conversationId || (typeof S !== 'undefined' && S && S.activeConv) || 'main';
      // 演示会话模式要带 x-p5-session（与 postAnswer 同口径）；此前只带 X-Requested-With，恢复请求 401（cc 2026-12-06 真机实测）
      var token = await fetchToken();
      var rh = { 'X-Requested-With': 'fetch' };
      if (token) rh['x-p5-session'] = token;
      var res = await fetch('/api/tomorrow/asks?conversationId=' + encodeURIComponent(id), {
        credentials: 'same-origin', headers: rh,
      });
      if (!res || !res.ok) return;
      var j = await res.json().catch(function () { return null; });
      var items = (j && Array.isArray(j.items)) ? j.items : [];
      items.forEach(function (item) {
        if (item.status !== 'pending') {
          statusOf(item.askId, item.status === 'answered' ? '已回答' : item.status === 'skipped' ? '已跳过' : '已过期', true);
        }
      });
      var item = items.filter(function (item) { return item.status === 'pending'; })[0];
      var chatBody = typeof document !== 'undefined' ? document.getElementById('chatBody') : null;
      if (!item || !chatBody) return;
      var data = { askId: item.askId, version: 2, questions: item.ask.questions, skipLabel: item.ask.skipLabel, collects: item.ask.collects, total: item.ask.questions.length, asks: [] };
      var env = { toast: function (t) { try { (typeof showToast === 'function') && showToast(String(t)); } catch (e) {} }, scrollDrawer: (typeof scrollDrawer === 'function') ? scrollDrawer : function () {} };
      // 快照里已有同 askId 的卡：innerHTML 快照不携带监听/样式（点不动）→ 清掉 id 让 renderCard 重建，再插回原位
      var dead = snapshotCardOf(item.askId);
      if (dead && dead.parentNode && dead.id) dead.id = '';
      var card = renderCard(chatBody, data, env);
      if (!card) return;
      card.dataset.restored = '1';
      if (dead && dead.parentNode && card !== dead) { dead.parentNode.insertBefore(card, dead); dead.parentNode.removeChild(dead); }
    } catch (e) { /* 恢复失败不影响页面 */ }
  }

  if (typeof window !== 'undefined') {
    window.__qaCard = {
      render: render,
      onTurnStarted: onTurnStarted,
      isAnswerText: isAnswerText,
      restore: restore,
      _pure: { buildReadableText: buildReadableText, pageCount: pageCount, canSubmit: canSubmit },
    };
    // 刷新恢复（协议第六节）：页面加载后拉本会话提问记录——pending 仍可答、已处理转只读。
    try {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { window.__qaCard.restore(); });
      else window.__qaCard.restore();
    } catch (e) {}
  }
})();
