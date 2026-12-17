/* public/tomorrow-v4.js —— 正式版界面（方案 v4，docs/plan/FE-PLAN-v4-正式版衔接-20261209.md）
 * 原则：简化的是「用法」不是「功能」。不常用的收进「更多」（点开即在），不再 display:none。
 *  1) 今天 / 记忆：次要区块收进页尾「更多」折叠（节点整体搬移，id 与事件不变）。
 *  2) 首次引导沿用现有三步引导；「我注意到」主动卡保持第一层。
 *  3) 今天的记录（日记 GET /api/tomorrow/diaries）：今天页第一层。
 *  5) 我能帮你做（技能 GET /api/tomorrow/skills）：对话快捷提问里一颗「我还能做什么」+「我的」一行；点技能 → 把开头句填进输入框（不替他发）。
 *  4) 定时任务（例程 /api/tomorrow/routines）：任务页顶部一行 + 新建 / 开关 / 删除。
 * 零依赖；鉴权同 tomorrow-export.js（账号模式 cookie，demo 模式 x-p5-session）。
 */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  function base() {
    if (window.TOMORROW_API_BASE === null) return null;
    return String(typeof window.TOMORROW_API_BASE === 'string' ? window.TOMORROW_API_BASE : '').replace(/\/+$/, '');
  }
  var tokenP = null;
  function token() {
    if (typeof window !== 'undefined' && typeof window.__tmSessionToken === 'function') return window.__tmSessionToken(); // 12-10：与页面共用一份会话令牌
    if (!tokenP) tokenP = fetch(base() + '/api/tomorrow/session', { method: 'POST', cache: 'no-store' })
      .then(function (r) { return r && r.ok ? r.json() : null; }).then(function (j) { return j && j.token || null; }).catch(function () { return null; });
    return tokenP;
  }
  function api(method, path, body) {
    var b = base();
    if (b === null) return Promise.resolve({ ok: false, data: null });
    if (method === 'GET' && window.TomorrowAPI?.getResult) {
      return TomorrowAPI.getResult('/api/tomorrow/' + path);
    }
    return token().then(function (t) {
      var h = { 'X-Requested-With': 'fetch' };
      if (t) h['x-p5-session'] = t;
      if (body !== undefined) h['content-type'] = 'application/json';
      return fetch(b + '/api/tomorrow/' + path, { method: method, headers: h, credentials: 'same-origin', cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
    }).then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { return { ok: r.ok, data: d }; }); })
      .catch(function () { return { ok: false, data: null }; });
  }
  /* 2026-12-14 产物下载/打开：demo 会话令牌在请求头不在 cookie，裸链接会 401；
     带令牌 fetch 成 blob 再下载/新开；无令牌（账号 cookie 模式）不拦截，走原生链接。 */
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href*="/api/generate/v1/artifacts/"]') : null;
    if (!a) return;
    e.preventDefault();
    var tokenP2 = (typeof window.__tmSessionToken === 'function') ? Promise.resolve(window.__tmSessionToken()) : Promise.resolve(null);
    var openNew = a.target === '_blank';
    var win = openNew ? window.open('', '_blank') : null;
    tokenP2.then(function (t) {
      var h = { 'X-Requested-With': 'fetch' }; if (t) h['x-p5-session'] = t;
      return fetch(a.href, { headers: h, credentials: 'same-origin' });
    })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.blob(); })
      .then(function (blob) {
        var url = URL.createObjectURL(blob);
        if (openNew) { if (win) { win.opener = null; win.location.href = url; } else window.open(url, '_blank', 'noopener'); }
        else {
          var tmp = document.createElement('a');
          tmp.href = url; tmp.download = a.getAttribute('download') || 'tomorrow-artifact.docx';
          document.body.appendChild(tmp); tmp.click(); tmp.remove();
        }
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      })
      .catch(function () { if (win) win.close(); toast('没下载成功，稍后再试一次'); });
  });
  function toast(msg) {
    if (typeof window.showToast === 'function') { window.showToast(msg); return; } // 用页面自己的提示，避免两套计时器互相提前收起
    var t = $('toast'), tx = $('toastText');
    if (!t || !tx) return;
    tx.textContent = msg; t.classList.add('show');
    setTimeout(function () { t.classList.remove('show'); }, 2200);
  }

  /* ---------- 1) 更多折叠 ---------- */
  function fold(page, id, label, keep) {
    var p = $(page);
    if (!p || $(id)) return;
    var d = document.createElement('details');
    d.className = 'v4-more'; d.id = id;
    d.innerHTML = '<summary>' + esc(label) + '</summary><div class="v4-more-body"></div>';
    var body = d.lastChild;
    Array.prototype.slice.call(p.children).forEach(function (el) {
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;
      if (keep(el)) return;
      body.appendChild(el);
    });
    p.appendChild(d);
  }
  var TODAY_KEEP = ['relationLine', 'tckToday', 'todayBatches', 'briefCard', 'todaySched', 'todayQuick', 'askHost', 'tckHistory']; /* P0-B 首屏只留卡片流+简报+日程/快捷；按正式任务卡：往期简报保留自身折叠入口（旧断言：不进「更多」）；每日记录等其余进「更多」 */
  function foldPages() {
    fold('page-today', 'todayMore', '更多：每天的记录、发现与资料、此刻情境、判断与回顾', function (el) {
      return TODAY_KEEP.indexOf(el.id) >= 0 || el.classList.contains('page-topbar') || el.classList.contains('hero');
    });
    /* lead 真机修正（beta05 390×844）：TCK 两张卡就有 900px+，简报卡原本排在它们后面（y≈1388），首屏完全看不到简报入口；
       而整张简报卡（284px）搬到 TCK 前又会把第一张 TCK 卡挤出首屏（bottom≈920）。折中：hero 之后放一条 44px「今日简报」入口
       （一行摘要 + 查看，点击滚到完整简报卡），首屏 = hero + 简报入口 + 第一张 TCK 卡完整可见；完整简报卡留在原位。 */
    var tod = $('page-today'), tck = $('todayBatches') || $('tckToday');
    /* R10.3b：把「今天的安排」提到首屏（今日简报入口之后、卡片流之前）——之前塞在 5 张大卡片后，首屏根本看不到，
       用户体感仍是“不显示”。 DOM 顺序：hero → 今天的安排 → 简报入口 → 卡片流。 */
    var ts = $('todaySched');
    if (tod && tck && ts && ts.parentNode === tod) { tod.insertBefore(ts, tck); }
    if (tod && tck && tck.parentNode === tod && !$('briefEntry')) {
      var be = document.createElement('button');
      be.id = 'briefEntry'; be.type = 'button'; be.className = 'brief-entry';
      be.setAttribute('aria-label', '今日简报：查看完整简报');
      be.innerHTML = '<span class="brief-entry-tag">今日简报</span><span class="brief-entry-text">看看今天的一句话简报</span><span class="brief-entry-go">查看 ›</span>';
      be.addEventListener('click', function () {
        var b = $('briefCard'); if (!b) return;
        if (b.scrollIntoView) b.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      tod.insertBefore(be, tck);
      var bt = $('briefText');
      var syncEntry = function () {
        var tx = be.querySelector('.brief-entry-text');
        if (tx && bt) { var s = (bt.innerText || '').replace(/\s+/g, ' ').trim(); if (s) tx.textContent = s; }
      };
      syncEntry();
      if (bt && typeof MutationObserver !== 'undefined') new MutationObserver(syncEntry).observe(bt, { childList: true, characterData: true, subtree: true });
      setTimeout(syncEntry, 800); setTimeout(syncEntry, 2400);
    }
    var mem = $('page-memory');
    if (mem && !$('memMore')) {
      /* Today 化：常用来源（memSourceTabs：全部/对话/语音/文档）留在卡片网格上方；
         次级筛选（关于我/最近变了/已过时/不再提）、自己加一条（factForm）、摘要条、偏好、不再提卡收进「更多」，不占首屏。 */
      var primary = $('memSourceTabs'), factsCard = $('memFactsCard');
      if (primary && factsCard && primary.parentNode !== factsCard) {
        factsCard.insertBefore(primary, $('memFilterNote') || $('factList'));
      }
      var moving = ['memSecondaryWrap', 'factForm'].map($).filter(Boolean);
      var strip = mem.querySelector(':scope > .strip'); if (strip) moving.push(strip);
      var pref = $('prefCard') || (function () { var r = mem.querySelector('.pref-row'); return r && r.closest('.card'); })();
      if (pref) moving.push(pref);
      var taboo = $('tabooCard'); if (taboo) moving.push(taboo);
      if (moving.length) {
        var d = document.createElement('details');
        d.className = 'v4-more'; d.id = 'memMore';
        d.innerHTML = '<summary>更多：最近变了、已过时、不再提、关于我</summary><div class="v4-more-body"></div>';
        moving.forEach(function (el) { d.lastChild.appendChild(el); });
        mem.appendChild(d);
      }
    }
  }

  /* ---------- 2) 首次引导：沿用现有三步引导（可「先逛逛」）+ 对话页问候与示例句，不再另加卡（交叉验证：重复）。
     「我注意到」主动卡属于第一层：被折叠进「更多」时搬回卡片下方。 */
  function keepProactive() {
    /* P0-A：「我注意到」是系统回执，后置到批次+TCK 之后（briefCard 前），不占首屏 C 位；动作原样保留 */
    var page = $('page-today'); if (!page) return;
    var sink = function () {
      var pc = $('proactiveCard'), anchor = $('briefCard');
      if (pc && anchor && anchor.parentNode === page && pc.nextSibling !== anchor) page.insertBefore(pc, anchor);
    };
    sink();
    new MutationObserver(sink).observe(page, { childList: true, subtree: true });
  }

  /* ---------- 3) 今天的记录 ---------- */
  function dayLabel(day) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || ''); if (!m) return day;
    return Number(m[2]) + '月' + Number(m[3]) + '日';
  }
  /* 标题只是「12月10日记录」时和日期重复：改用正文开头一句当标题 */
  function diaryHead(d) {
    var t = String(d.title || ''), x = String(d.text || '');
    if (t && !/记录$|日记$/.test(t)) return t;
    var first = x.split(/[。！？\n]/)[0] || x;
    return first.length > 22 ? first.slice(0, 22) + '…' : first;
  }
  function diaryAll() {
    var w = $('v4DiarySheet');
    if (!w) {
      w = document.createElement('div'); w.id = 'v4DiarySheet'; w.className = 'v4-sheet-wrap';
      w.innerHTML = '<div class="v4-sheet" role="dialog" aria-label="每天的记录"><div class="v4-sheet-h"><b>每天的记录</b><button type="button" class="v4-x" aria-label="关闭">×</button></div><div class="v4-sheet-b">加载中…</div></div>';
      document.body.appendChild(w);
      w.addEventListener('click', function (e) { if (e.target === w || e.target.closest('.v4-x')) w.classList.remove('show'); });
    }
    requestAnimationFrame(function () { w.classList.add('show'); });
    api('GET', 'diaries?limit=60').then(function (r) {
      var body = w.querySelector('.v4-sheet-b');
      /* 请求失败/超时不等于「还没有记录」：失败说实话并给重试，空数据才说「还没有记录」。 */
      if (!r || !r.ok || !r.data || !Array.isArray(r.data.items)) {
        body.innerHTML = '<p class="v4-muted">记录暂时没取到，网络好了会自动补上。</p><button type="button" class="v4-link" id="v4DiaryAllRetry">重试</button>';
        return;
      }
      var items = r.data.items.filter(function (d) { return d.state === 'fresh' && d.text; });
      body.innerHTML = items.length ? items.map(function (d) {
        return diaryItemHtml(d);
      }).join('') : '<p class="v4-muted">还没有记录。</p>';
    });
  }
  /* B2：ui-manifest 拉取失败/模块被禁用时，新壳 hasModule 返回 false；等壳 ready 后用旧逻辑兜底渲染一次，
     避免首屏停在“正在读你今天的安排…”（正常路径由 today-schedule 模块接管，不会进这里）。 */
  if (window.TM && window.TM.ready && typeof window.TM.ready.then === "function") {
    window.TM.ready.then(function () {
      if (window.TM && !window.TM.hasModule("today-schedule") && !todaySchedHtml) { todaySched(); }
    });
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('#v4DiaryAll')) { diaryAll(); return; }
    if (e.target.closest('#v4DiaryAllRetry')) {
      var body = document.querySelector('#v4DiarySheet .v4-sheet-b');
      if (body) body.innerHTML = '<p class="v4-muted">正在重新读取…</p>';
      diaryAll(); return;
    }
    if (e.target.closest('#v4DiaryRetry')) {
      var box = $('v4Diary');
      if (box) box.innerHTML = '<h2 class="sec-title">每天的记录</h2><div class="card v4-diary-empty">正在重新读取…</div>';
      diary(); return;
    }
  });
  // 一天的记录：点开看全文 + 那天的几件事；可以删掉这一天（同样的原话不会再写回来）
  function diaryItemHtml(d) {
    var ev = Array.isArray(d.events) ? d.events.filter(Boolean).slice(0, 8) : [];
    return '<details class="card v4-diary-item" data-day="' + esc(d.day) + '"><summary><span class="v4-d-day">' + esc(dayLabel(d.day)) + '</span><span class="v4-d-title">' + esc(diaryHead(d)) + '</span></summary>' +
      '<p class="v4-d-text">' + esc(d.text) + '</p>' +
      (ev.length ? '<ul class="v4-d-ev">' + ev.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
      '<button type="button" class="v4-d-del" data-diary-del="' + esc(d.day) + '">删掉这一天的记录</button></details>';
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-diary-del]'); if (!b) return;
    var day = b.dataset.diaryDel;
    if (!window.confirm('删掉' + dayLabel(day) + '的记录？那天说过的原话还在；以后那天又说了新的事才会重新写。')) return;
    b.disabled = true;
    api('DELETE', 'diaries/' + encodeURIComponent(day)).then(function (r) {
      if (!r.ok) { b.disabled = false; toast((r.data && r.data.message) || '没删成，稍后再试'); return; }
      toast('删了');
      Array.prototype.forEach.call(document.querySelectorAll('.v4-diary-item[data-day="' + day + '"]'), function (x) { x.remove(); });
      diaryRetry = 99; diary(); // 不触发补写轮询，只刷新列表
    });
  });
  var diaryRetry = 0;
  function diary() {
    var host = $('page-today'); if (!host) return;
    var box = $('v4Diary');
    if (!box) {
      box = document.createElement('section');
      box.id = 'v4Diary'; box.className = 'v4-diary'; box.setAttribute('aria-label', '今天的记录');
      var more = $('todayMore');
      var moreBody = more && more.querySelector('.v4-more-body');
      if (moreBody) moreBody.insertBefore(box, moreBody.firstChild); else host.insertBefore(box, more || null);
    }
    api('GET', 'diaries?limit=7').then(function (r) {
      /* 弱网 P1：请求失败/超时不能装成「还没记录」。只有真读到空列表才说「和我聊聊…」，
         读不到就说「暂时没取到」并给重试。 */
      if (!r || !r.ok || !r.data || !Array.isArray(r.data.items)) {
        box.innerHTML = '<h2 class="sec-title">每天的记录</h2>' +
          '<div class="card v4-diary-empty" role="status">每天的记录暂时没取到，网络好了会自动补上。' +
          '<button type="button" class="v4-link" id="v4DiaryRetry">重试</button></div>';
        return;
      }
      var items = r.data.items;
      var fresh = items.filter(function (d) { return d.state === 'fresh' && d.text; }).slice(0, 3);
      var html = '<h2 class="sec-title">每天的记录</h2>';
      if (!fresh.length) {
        html += '<div class="card v4-diary-empty">' + (items.length && r.data.updating ? '正在整理你今天说过的话…' : '和我聊聊，日子会慢慢被记录下来。') + '</div>';
      } else {
        html += fresh.map(function (d) {
          return diaryItemHtml(d);
        }).join('');
      }
      if (fresh.length && items.filter(function (d) { return d.state === 'fresh'; }).length > 3) html += '<button type="button" class="v4-link" id="v4DiaryAll">看全部记录</button>';
      if (box.dataset.html !== html) { // 内容没变不重画；变了也保留正展开着的（后台补写轮询时不把他正看的收起）
        var openDays = Array.prototype.map.call(box.querySelectorAll('.v4-diary-item[open]'), function (x) { return x.dataset.day; });
        box.dataset.html = html;
        box.innerHTML = html;
        openDays.forEach(function (d) { var x = box.querySelector('.v4-diary-item[data-day="' + d + '"]'); if (x) x.open = true; });
      }
      if (r.data && r.data.updating && diaryRetry < 3) { diaryRetry += 1; setTimeout(diary, 8000); }
    });
  }


  /* ---------- 5) 我能帮你做 ---------- */
  var skillsCache = null;
  function starter(sk) {
    var ex = (sk.examples && sk.examples[0]) || '';
    var cut = ex.search(/[：:]/);
    if (cut > 0) return ex.slice(0, cut + 1);
    return ex || ('帮我' + sk.name);
  }
  function openSkills() {
    var wrap = $('v4Skills');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'v4Skills'; wrap.className = 'v4-sheet-wrap';
      wrap.innerHTML = '<div class="v4-sheet" role="dialog" aria-label="我能帮你做"><div class="v4-sheet-h"><b>我能帮你做</b><button type="button" class="v4-x" aria-label="关闭">×</button></div><div class="v4-sheet-b">加载中…</div></div>';
      document.body.appendChild(wrap);
      wrap.addEventListener('click', function (e) {
        if (e.target === wrap || e.target.closest('.v4-x')) { wrap.classList.remove('show'); return; }
        var b = e.target.closest('[data-skill]'); if (!b) return;
        var sk = (skillsCache || []).filter(function (x) { return x.id === b.dataset.skill; })[0]; if (!sk) return;
        wrap.classList.remove('show');
        var tab = document.querySelector('[data-tab="chat"]'); if (tab) tab.click();
        var input = $('composerInput');
        if (input) { input.value = starter(sk); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); try { input.setSelectionRange(input.value.length, input.value.length); } catch (e2) {} }
      });
    }
    requestAnimationFrame(function () { wrap.classList.add('show'); });
    var body = wrap.querySelector('.v4-sheet-b');
    (skillsCache ? Promise.resolve(skillsCache) : api('GET', 'skills').then(function (r) {
      skillsCache = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items.filter(function (x) { return x.enabled !== false; }) : null;
      return skillsCache;
    })).then(function (items) {
      if (!items || !items.length) { body.innerHTML = '<p class="v4-muted">暂时没取到，稍后再试。你也可以直接跟我说想做什么。</p>'; return; }
      var groups = {};
      items.forEach(function (x) { (groups[x.category || '其他'] = groups[x.category || '其他'] || []).push(x); });
      body.innerHTML = Object.keys(groups).map(function (g) {
        return '<p class="v4-sk-g">' + esc(g) + '</p>' + groups[g].map(function (x) {
          return '<button type="button" class="v4-sk" data-skill="' + esc(x.id) + '"><b>' + esc(x.name) + '</b><span>' + esc(String(x.description || '').split(/[。：]/)[0].replace(/用户/g, '你')) + '</span></button>';
        }).join('');
      }).join('') + '<p class="v4-muted">点一下，我把开头写好，你接着说就行。</p>';
    });
  }
  function skillEntries() {
    Array.prototype.forEach.call(document.querySelectorAll('#chatBody .chips'), function (c) {
      if (c.querySelector('[data-v4-skills]')) return;
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.setAttribute('data-v4-skills', '1'); b.textContent = '查看全部技能';
      c.appendChild(b);
    });
    var more = $('mineMore');
    if (more && !$('v4SkillsRow')) {
      var row = document.createElement('button');
      row.type = 'button'; row.className = 'mine-row'; row.id = 'v4SkillsRow'; row.setAttribute('data-v4-skills', '1');
      row.innerHTML = '<span class="t">我能帮你做</span>' + (more.querySelector('svg.chev') ? more.querySelector('svg.chev').outerHTML : '');
      more.parentNode.insertBefore(row, more);
    }
  }


  /* ---------- 6) P0 清单（docs/plan/UI-OPT-LIST-20261209.md） ---------- */
  // P0-1 今天页：有 AI 卡时，下面批次收成一行「还有 N 件事」，点开再看（同一件事不出现两遍）
  // P0-2 AI 卡下按钮：只露「不想看/不要了」「有用」（「办了」在还要吗卡上也露），其余收进「…」
  // P0-3 空状态：批次没东西时给 3 个马上能点的事
  // P0-7 「今天可能和…有关」挪到问候下
  function todayTidy() {
    var tck = $('tckToday'), tb = $('todayBatches'), page = $('page-today');
    if (!page) return;
    /* P0-A Today 折中版（运行时重排，静态 HTML 顺序不动、旧断言绿）：
       hero → briefEntry → todayBatches 直接展开 → TCK 精简重点 → proactive → briefCard…；
       往期简报 #tckHistory 保留自身折叠入口（旧断言：不被折进「更多」），不在此搬移。 */
    var slots = tb ? tb.querySelectorAll('#todayBatchesList .tb-slot').length : 0;
    if (tb && tck && tb.parentNode === page && tck.parentNode === page) {
      var be = $('briefEntry');
      /* R7.1/B1（V1 E1 复验）：视觉首卡必须是「今日批次首卡=带豆包去洗澡」，不能是 TCK 的
         「待办·报销单」冒充首卡。顺序：hero → briefEntry → todayBatches（今日批次流，首卡带豆包）
         → tckToday(精简重点，降位) → …。brief/hero 的「最上面是「X」」= 今日批次首卡。 */
      if (tb.nextSibling !== tck) page.insertBefore(tb, tck);
      if (be && be.parentNode === page && be.nextSibling !== tb) page.insertBefore(be, tb);
      /* R10.3b：todayTidy 会把 tb/tck 提到前面，把「今天的安排」再放回首屏——hero → 今天的安排 → 简报入口 → 卡片流。
         幂等：ts.nextSibling === be 时不再搬，避免 MutationObserver 自激。 */
      var ts = $('todaySched');
      if (ts && ts.parentNode === page && tb && be && be.parentNode === page && ts.nextSibling !== be) page.insertBefore(ts, be);
    }
    if (tb) {
      /* 批次不再收成「还有 N 件事」：首卡直接可见；旧 bar 元素保留但隐藏（兼容旧引用） */
      if (tb.classList.contains('v4-fold')) tb.classList.remove('v4-fold');
      if (tb.classList.contains('v4-open')) tb.classList.remove('v4-open');
      var bar = $('v4TbBar');
      if (bar && !bar.hidden) bar.hidden = true;
    }
    if (tck) {
      var cards = Array.prototype.slice.call(tck.querySelectorAll(':scope > .tck-card'));
      if (cards.length) {
        var first = cards[0];
        if (!first.classList.contains('tck-compact')) first.classList.add('tck-compact');
        if (!first.querySelector('.tck-compact-btn')) {
          var eb = document.createElement('button');
          eb.type = 'button'; eb.className = 'tck-compact-btn'; eb.textContent = '展开这张重点';
          eb.setAttribute('aria-expanded', 'false');
          eb.addEventListener('click', function () {
            var open = first.classList.toggle('tck-expanded');
            tck.classList.toggle('tck-lead-open', open);
            eb.textContent = open ? '收起这张重点' : '展开这张重点';
            eb.setAttribute('aria-expanded', open ? 'true' : 'false');
          });
          var actRow = first.querySelector('.tck-card-actions');
          if (actRow) first.insertBefore(eb, actRow); else first.appendChild(eb);
        }
        var rest = cards.slice(1);
        if (rest.length) {
          var foldD = tck.querySelector(':scope > .tck-more-fold');
          if (!foldD) {
            foldD = document.createElement('details');
            foldD.className = 'tck-more-fold';
            foldD.innerHTML = '<summary></summary><div class="tck-more-body"></div>';
            var hiddenRow = tck.querySelector(':scope > .tck-hidden, :scope > .tck-resolved');
            if (hiddenRow) tck.insertBefore(foldD, hiddenRow); else tck.appendChild(foldD);
          }
          var body = foldD.querySelector('.tck-more-body');
          rest.forEach(function (c) { if (c.parentNode !== body) body.appendChild(c); });
          var sum = foldD.querySelector('summary');
          var label = '还有 ' + body.querySelectorAll('.tck-card').length + ' 张今日重点，点开看';
          if (sum && sum.textContent !== label) sum.textContent = label;
        }
        if (tck.classList.contains('tck-lead-open') && !tck.querySelector('.tck-card.tck-expanded')) {
          tck.classList.remove('tck-lead-open');
        }
      }
    }
    if (tck) Array.prototype.forEach.call(tck.querySelectorAll('.tck-card-actions'), function (row) {
      if (row.querySelector('.v4-dots')) return;
      Array.prototype.forEach.call(row.querySelectorAll('.tck-mini-btn'), function (b) {
        var t = b.textContent.trim();
        if (t === '已处理' || t === '每天给我看这个') b.classList.add('v4-sec');
      });
      if (!row.querySelector('.v4-sec')) return;
      var d = document.createElement('button');
      d.type = 'button'; d.className = 'tck-mini-btn v4-dots'; d.textContent = '…'; d.setAttribute('aria-label', '更多操作');
      d.addEventListener('click', function () { row.classList.add('v4-open'); });
      row.appendChild(d);
    });
    // 简报紧邻今日安排时，直接展示正文。
    var shortcut = $('briefEntry');
    if (shortcut) shortcut.hidden = !slots && !(tck && tck.querySelector('.tck-card'));
    var qs = $('v4Quick');
    var sk = $('todayBatchesSkeleton'), errBox = $('todayBatchesError');
    var empty = tb ? slots === 0 && !(sk && !sk.hidden) && !(errBox && !errBox.hidden) && !page.classList.contains('v4-loading') : true; // 还在加载 / 出错时不放起步项（老用户会误以为自己什么都没有）
    if (empty && !qs) {
      qs = document.createElement('div');
      qs.id = 'v4Quick'; qs.className = 'v4-quick';
      qs.innerHTML = '<p class="v4-q-t">正在读取你现在的安排…</p>';
      /* S5（A4）：空态起步不再写死三件套——复用同一动态建议服务（surface=today，limit=3）：
         空账号 → 诚实通用起步；有记忆/材料/项目但今天无安排 → 与此刻相关的真实建议。点一下只填输入框、不自动发。 */
      var paintQuick = function (items, mode, error) {
        if (!qs) { return; }
        while (qs.firstChild) { qs.removeChild(qs.firstChild); }
        var head = document.createElement('p'); head.className = 'v4-q-t';
        head.textContent = error ? '可以先从这几件开始 · 通用起步（不是个性化推荐）'
          : (mode === 'starter' ? '还没有足够的你的数据 · 可以先从这几件开始'
            : (mode === 'mixed' ? '可以先从这几件开始（部分来自你现在的安排）' : '根据你现在的安排，可以先做这几件'));
        qs.appendChild(head);
        (items || []).slice(0, 3).forEach(function (it) {
          var b = document.createElement('button'); b.type = 'button'; b.className = 'v4-q';
          b.setAttribute('data-tmn-v4q-text', it.text || '');
          if (it.id) { b.setAttribute('data-tmn-v4q-id', it.id); }
          b.title = it.starter ? '通用起步（不基于你的数据）' : (it.reason || '来自你的真实数据');
          var bt = document.createElement('b'); bt.textContent = it.text || '';
          var sp = document.createElement('span'); sp.textContent = it.starter ? '通用起步 · 点一下填进输入框' : (it.reason || '点一下填进输入框，改完再发');
          b.appendChild(bt); b.appendChild(sp);
          qs.appendChild(b);
        });
      };
      var loadQuick = function (tries) {
        if (typeof window.__tmnQuickFetch !== 'function') {
          if (tries < 16) { setTimeout(function () { loadQuick(tries + 1); }, 250); }
          return;
        }
        window.__tmnQuickFetch('today', 3).then(function (res) {
          paintQuick((res && res.items) || [], (res && res.mode) || 'live', !!(res && res.error));
        });
      };
      qs.addEventListener('click', function (e) {
        var b = e.target.closest('[data-tmn-v4q-text]'); if (!b) return;
        var id = b.getAttribute('data-tmn-v4q-id') || '';
        if (id && typeof window.__tmnCoolAdd === 'function') { try { window.__tmnCoolAdd(id); } catch (e2) {} }
        var c = document.querySelector('[data-tab="chat"]'); if (c) c.click();
        var i = $('composerInput'); if (i) { i.value = b.getAttribute('data-tmn-v4q-text') || ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.focus(); }
      });
      var anchor = $('todayBatches') || $('v4Diary');
      if (anchor) anchor.parentNode.insertBefore(qs, anchor);
      loadQuick(0);
    }
    if (qs) qs.hidden = !empty;
    page.classList.toggle('v4-quick-on', !!qs && !qs.hidden); // 起步项在时，批次自带的空状态卡不再重复
    var rl = $('relationLine'), hero = page.querySelector('.hero .hero-main') || page.querySelector('.hero');
    if (rl && hero && rl.parentNode !== hero) hero.appendChild(rl);
  }
  function paintBar() {
    var bar = $('v4TbBar'), tb = $('todayBatches'); if (!bar || !tb) return;
    var open = tb.classList.contains('v4-open');
    bar.textContent = open ? '收起' : '还有 ' + (bar.dataset.n || '') + ' 件事，点开看';
    bar.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  // P0-5 「认识我」全没填时收成一行，点开再填
  // 形象页也能跳到资料表单。外层折叠时同步展开，避免表单在屏外。
  var profileToggle = $('profileOpen'), profileFormCard = $('profilePanel');
  if (profileToggle && profileFormCard) {
    var syncProfile = function () {
      profileToggle.setAttribute('aria-expanded', String(!profileFormCard.hidden));
      if (!profileFormCard.hidden) $('personalSettings').open = true;
    };
    new MutationObserver(syncProfile).observe(profileFormCard, { attributes:true, attributeFilter:['hidden'] });
    syncProfile();
  }
  var editProfile = $('apProfileBtn');
  if (editProfile) editProfile.addEventListener('click', function () {
    var group = $('personalSettings');
    if (group) { group.open = true; group.scrollIntoView({block:'start'}); }
  });
  function mineTidy() {
    /* 复盘卡默认收起（整卡 1000px+ 会把设置族全顶出首屏）：钳高+展开按钮，重渲染后补回 */
    var rc = $('reviewCard');
    if (rc && !rc.querySelector('.review-fold-btn')) {
      rc.classList.add('review-folded');
      var fb = document.createElement('button');
      fb.type = 'button'; fb.className = 'review-fold-btn'; fb.textContent = '展开本周复盘';
      fb.setAttribute('aria-expanded', 'false');
      fb.addEventListener('click', function () {
        var open = rc.classList.toggle('review-open');
        fb.textContent = open ? '收起本周复盘' : '展开本周复盘';
        fb.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      rc.appendChild(fb);
      if (!rc.__foldObs) { rc.__foldObs = new MutationObserver(function () { mineTidy(); }); rc.__foldObs.observe(rc, { childList: true }); }
    }
    /* R10.4 按 Today 梳理：日历不再埋在「通知与提醒」下面 3063px 处——提到资料页顶部（profile 之后、本周复盘之前）；
       幂等：日历标题+卡已在 reviewCard 前就不动。 */
    var mp = $('page-mine'), rc = $('reviewCard'), sc = $('schedCard'), pf = mp && mp.querySelector(':scope > .profile');
    if (mp && rc && sc && pf && mp === rc.parentNode && mp === sc.parentNode && mp === pf.parentNode) {
      var sh = sc.previousElementSibling;
      var sht = sh && sh.classList && sh.classList.contains('sec-title') ? sh : null;
      if (sc.nextSibling !== rc || (sht && sht.nextSibling !== sc)) {
        if (sht) mp.insertBefore(sht, rc);
        mp.insertBefore(sc, rc);
      }
    }
  }
  // P0-8 第一次建带时间的任务、还没开推送：弹一次怎么收提醒
  window.__v4PushGuide = function () {
    try { if (localStorage.getItem('tm-push-guide') === '1') return; localStorage.setItem('tm-push-guide', '1'); } catch (e) { return; }
    var ios = /iP(hone|ad|od)/.test(navigator.userAgent) && !navigator.standalone;
    var w = document.createElement('div');
    w.className = 'v4-sheet-wrap'; w.id = 'v4Push';
    w.innerHTML = '<div class="v4-sheet" role="dialog" aria-label="到点提醒"><div class="v4-sheet-h"><b>要到点提醒你吗？</b><button type="button" class="v4-x" aria-label="关闭">×</button></div>' +
      (ios ? '<ol class="v4-steps"><li>点 Safari 底部的「分享」</li><li>选「添加到主屏幕」</li><li>从主屏幕打开 Tomorrow，再点下面按钮</li></ol><p class="v4-muted">iPhone 只有从主屏幕打开才能收到提醒。</p>'
           : '<p class="v4-muted" style="text-align:left">开了以后，任务到点我会提醒你；不开也能在任务页看到。</p>') +
      '<button type="button" class="btn btn-primary v4-push-go">' + (ios ? '我已从主屏幕打开，开启提醒' : '开启提醒') + '</button></div>';
    document.body.appendChild(w);
    requestAnimationFrame(function () { w.classList.add('show'); });
    w.addEventListener('click', function (e) {
      if (e.target === w || e.target.closest('.v4-x')) { w.classList.remove('show'); return; }
      if (e.target.closest('.v4-push-go')) {
        w.classList.remove('show');
        var b = $('notifySubBtn'); if (b && !b.disabled) b.click(); else toast('去「我的 → 更多设置 → 订阅推送」开启');
      }
    });
  };


  /* ---------- 7) 后台任务进度条：派出去的活在跑时，输入框上方一行「在后台查…可以先去做别的」 ---------- */
  var RUN = { queued: 1, planning: 1, running: 1 };
  var agentItems = [], agentTick = null;
  function agentPill() {
    var form = $('composer'); if (!form) return;
    var pill = $('v4AgentPill');
    var running = agentItems.filter(function (t) { return t && RUN[t.status]; });
    var asking = agentItems.filter(function (t) { return t && t.status === 'pending_user_answer'; });
    if (!running.length && !asking.length) { if (pill) pill.hidden = true; if (agentTick) { clearInterval(agentTick); agentTick = null; } return; }
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'v4AgentPill'; pill.className = 'v4-agent'; pill.setAttribute('role', 'status'); pill.setAttribute('aria-live', 'polite');
      form.parentNode.insertBefore(pill, form);
    }
    pill.hidden = false;
    if (asking.length) {
      pill.innerHTML = '<span class="v4-ag-dot ask"></span><span>「' + esc(asking[0].name) + '」在等你定一下，看上面的消息，直接回我就行</span>';
    } else {
      var t = running[0], since = Date.parse(t.startedAt || t.createdAt || '') || Date.now();
      var min = Math.max(0, Math.floor((Date.now() - since) / 60000));
      pill.innerHTML = '<span class="v4-ag-dot"></span><span>正在后台查「' + esc(t.name) + '」' + (running.length > 1 ? '等 ' + running.length + ' 件' : '') +
        ' · ' + (min < 1 ? '刚开始' : '已 ' + min + ' 分钟') + '<small>好了会发在这里，可以先去做别的</small></span>' +
        '<button type="button" class="v4-ag-stop" data-ag-stop="' + esc(t.taskId) + '" data-ag-name="' + esc(t.name) + '">停下</button>';
    }
    if (!agentTick) agentTick = setInterval(agentPill, 30000);
  }
  document.addEventListener('tomorrow:agent-tasks', function (e) { agentItems = Array.isArray(e.detail) ? e.detail : []; agentPill(); });


  /* ---------- 8) 后台结果卡：一句结论 + 最多 3 个要点 + 来源标签，「看全文」展开原文（原文一字不删，只是先收起） ---------- */
  function plain(x) { return String(x || '').replace(/\*\*|__|`|^#+\s*|^[-*]\s+|\[\d+\]/gm, '').replace(/\s+/g, ' ').trim(); }
  function agentCard(msg) {
    var bubble = msg.querySelector('.bubble');
    if (!bubble || msg.dataset.v4Card) return;
    var raw = bubble.textContent || '';
    var head = /^后台任务「([^」]+)」做完了。/.exec(raw);
    if (!head) return;
    msg.dataset.v4Card = '1';
    var srcAt = raw.lastIndexOf('\n来源：');
    var body = (srcAt > 0 ? raw.slice(0, srcAt) : raw).slice(head[0].length);
    var sources = srcAt > 0 ? raw.slice(srcAt + 4).split('\n').map(function (l) { return l.replace(/^\s*\d+\.\s*/, '').trim(); }).filter(Boolean).slice(0, 5) : [];
    var paras = body.split(/\n\s*\n|\n-{3,}\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    var lead = plain((paras[0] || '').replace(/^\*\*[^*]{0,20}\*\*[:：]?/, '')).replace(/^(先说结论|结论|总结)[（(][^）)]*[）)]?[:：]?\s*/, '').replace(/^(先说结论|结论|总结)[:：]\s*/, '');
    var points = [];
    body.split('\n').forEach(function (l) {
      var m = /^\s*(?:\*\*)?\s*(?:\d+[)）.、]|[一二三四五六][、.])\s*(.+?)(?:\*\*)?\s*$/.exec(l);
      if (m && points.length < 3) points.push(plain(m[1]).replace(/\s*[—-]{1,2}\s*/, ' · ').slice(0, 40));
    });
    var card = document.createElement('div');
    card.className = 'v4-res';
    card.innerHTML = '<p class="v4-res-h"><span class="v4-res-ok"></span>查完了 · ' + esc(head[1]) + '</p>' +
      (lead ? '<p class="v4-res-lead">' + esc(lead.length > 110 ? lead.slice(0, 110) + '…' : lead) + '</p>' : '') +
      (points.length ? '<ol class="v4-res-pts">' + points.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ol>' : '') +
      (sources.length ? '<div class="v4-res-src">' + sources.map(function (x) { return '<span>' + esc(x.split(' · ').pop()) + '</span>'; }).join('') + '</div>' : '') +
      '<button type="button" class="v4-res-more" aria-expanded="false">看全文</button>';
    bubble.parentNode.insertBefore(card, bubble);
    bubble.classList.add('v4-res-full');
    card.querySelector('.v4-res-more').addEventListener('click', function () {
      var open = msg.classList.toggle('v4-res-open');
      this.textContent = open ? '收起全文' : '看全文'; this.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }
  function agentCards() { Array.prototype.forEach.call(document.querySelectorAll('#chatBody .msg.bot'), agentCard); }

  /* ---------- 4) 定时任务 ---------- */
  var WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  var lastRoutines = [];
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function todayStr() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  /* 例程时间表按业务时区（与 scheduleText 同一口径，见页面 Asia/Shanghai）解读；手机在别的时区也不错位 */
  function zParts(d) {
    var o = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short' })
      .formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    return o;
  }
  function nextText(iso) {
    var d = new Date(iso); if (isNaN(d)) return '';
    var a = zParts(d), n = zParts(new Date());
    var key = function (x) { return Date.UTC(+x.year, +x.month - 1, +x.day); };
    var diff = Math.round((key(a) - key(n)) / 864e5);
    var wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[a.weekday];
    var day = diff === 0 ? '今天' : diff === 1 ? '明天' : a.month + '月' + a.day + '日 周' + WEEK[wd];
    return day + ' ' + a.hour + ':' + a.minute + (Number(a.second) ? ':' + a.second : '');
  }
  function routines() {
    var view = $('taskListView'), list = $('taskList'); if (!view || !list) return;
    var box = $('v4Routines');
    if (!box) {
      box = document.createElement('section');
      box.id = 'v4Routines'; box.className = 'v4-routines';
      /* R10.3 按 Today 梳理：定时例程是独立一类，放到「待办 / 看板」标题之前（列表/看板都可见），
         不再埋在 20+ 条待办之后折叠着看不见；下方待办任务按「已逾期→今天→接下来」时间排。 */
      var secTitle = view.querySelector('.task-sec-title');
      var anchor = secTitle || $('taskList') || $('taskSchedEntry');
      if (anchor && anchor.parentNode === view) view.insertBefore(box, anchor);
      else view.appendChild(box);
      box.addEventListener('click', onRoutineClick);
      box.addEventListener('submit', onRoutineSubmit);
      box.addEventListener('change', function (e) { if (e.target.name === 'rep') { var d = e.target.form.date; d.hidden = e.target.value !== 'once'; d.required = !d.hidden; } });
      box.addEventListener('toggle', function (e) { box.dataset.open = e.target.open ? '1' : '0'; }, true);
    }
    api('GET', 'routines').then(function (r) {
      var items = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : [];
      /* R10.3：例程按「下次触发」从早到晚排（其次按每天时刻/标题），不按创建顺序乱摆。 */
      items = items.slice().sort(function (a, b) {
        var am = Date.parse(a && a.nextRunAt || ''), bm = Date.parse(b && b.nextRunAt || '');
        if (!isFinite(am)) am = Infinity; if (!isFinite(bm)) bm = Infinity;
        if (am !== bm) return am - bm;
        var aa = String((a && a.schedule && a.schedule.at) || ''), ba = String((b && b.schedule && b.schedule.at) || '');
        if (aa !== ba) return aa < ba ? -1 : 1;
        return String((a && a.title) || '').localeCompare(String((b && b.title) || ''), 'zh-CN');
      });
      lastRoutines = items;
      /* 后台刷新不能吃掉正在填的内容（交叉验证发现：切页刷新时输入被清空） */
      var of = box.querySelector('form'), keep = of && !box.dataset.clear ? { title: of.title.value, rep: of.rep.value, at: of.at.value, focus: of.contains(document.activeElement) ? document.activeElement.name : '' } : null;
      delete box.dataset.clear;
      box.innerHTML = '<details class="card v4-rt"' + (box.dataset.open === '1' ? ' open' : '') + '><summary><span class="v4-rt-t">定时例程</span><span class="v4-rt-n">' +
        (!r.ok ? '暂时没取到' : items.length ? items.length + ' 个' : '还没有') + '</span></summary>' +
        items.map(function (x) {
          return '<div class="v4-rt-row' + (x.enabled === false ? ' off' : '') + '"><span class="v4-rt-tt">' + esc(x.title) + '<small>' + esc(String(x.scheduleText || '').replace(/^每周 一、二、三、四、五/, '工作日').replace(/^每周 (日、六|六、日)/, '周末')) + (x.enabled === false ? ' · 已暂停' : (x.nextRunAt ? ' · 下次 ' + esc(nextText(x.nextRunAt)) : '')) + '</small></span>' +
            '<button type="button" class="btn btn-ghost" data-rt-toggle="' + esc(x.id) + '" data-on="' + (x.enabled === false ? '0' : '1') + '">' + (x.enabled === false ? '开启' : '暂停') + '</button>' +
            '<button type="button" class="btn btn-ghost" data-rt-del="' + esc(x.id) + '" aria-label="删除">删除</button></div>';
        }).join('') +
        '<form class="v4-rt-form"><input name="title" maxlength="40" placeholder="比如：吃维生素" required>' +
        '<select name="rep"><option value="daily">每天</option><option value="work">工作日</option><option value="weekend">周末</option>' +
        WEEK.map(function (w, i) { return '<option value="w' + i + '">每周' + w + '</option>'; }).join('') + '<option value="once">只提醒一次</option></select>' +
        '<input name="date" type="date" hidden value="' + todayStr() + '">' +
        '<input name="at" type="time" value="09:00" required><button class="btn btn-primary" type="submit">添加</button></form></details>';
      var nf = box.querySelector('form');
      if (keep && nf) { nf.title.value = keep.title; nf.rep.value = keep.rep; nf.at.value = keep.at; nf.date.hidden = keep.rep !== 'once'; if (keep.focus && nf[keep.focus]) nf[keep.focus].focus(); }
    });
  }
  /* 批A：聊天 routine.created 后刷新定时任务区（回执卡调用） */
  window.__v4RefreshRoutines = function () { routines(); };
  function onRoutineClick(e) {
    var box = $('v4Routines'), b = e.target.closest('button'); if (!b) return;
    box.dataset.open = '1';
    if (b.dataset.rtToggle) {
      api('PATCH', 'routines/' + encodeURIComponent(b.dataset.rtToggle), { enabled: b.dataset.on !== '1' }).then(function (r) { toast(r.ok ? '已更新' : '没成功，稍后再试'); routines(); });
    } else if (b.dataset.rtDel) {
      if (!window.confirm('删除这个定时任务？')) return;
      api('DELETE', 'routines/' + encodeURIComponent(b.dataset.rtDel)).then(function (r) { toast(r.ok ? '已删除' : '没成功，稍后再试'); routines(); });
    }
  }
  function onRoutineSubmit(e) {
    e.preventDefault();
    var f = e.target, rep = f.rep.value, at = f.at.value, schedule;
    if (rep === 'daily') schedule = { type: 'daily', at: at };
    else if (rep === 'work') schedule = { type: 'weekly', at: at, days: [1, 2, 3, 4, 5] };
    else if (rep === 'weekend') schedule = { type: 'weekly', at: at, days: [0, 6] };
    else if (rep === 'once') schedule = { type: 'once', at: at, date: f.date.value };
    else schedule = { type: 'weekly', at: at, days: [Number(rep.slice(1))] };
    $('v4Routines').dataset.open = '1';
    var same = (lastRoutines || []).filter(function (x) { return x.title === f.title.value.trim() && JSON.stringify(x.schedule) === JSON.stringify(schedule); })[0];
    if (same) { toast('已经有一个一样的了'); return; } // 防手滑重复添加
    var btn = f.querySelector('[type=submit]'); if (btn) btn.disabled = true;
    api('POST', 'routines', { title: f.title.value.trim(), schedule: schedule }).then(function (r) {
      toast(r.ok ? '已添加，到点提醒你' : ((r.data && r.data.message) || '没成功，稍后再试'));
      if (r.ok) $('v4Routines').dataset.clear = '1'; else if (btn) btn.disabled = false;
      routines();
    });
  }


  /* ---------- §1.4 今日日程摘要：当天 events/range，最多 5 条 ----------
     纪律：page-today 有 MutationObserver——渲染先比对 HTML 字符串，相同不写，避免自激。 */
  var todaySchedHtml = null, todaySchedBusy = false, todayScheduleAdopted = false;
  function todaySchedPaint(html) {
    var body = $('todaySchedBody'); if (!body || html === todaySchedHtml) return;
    todaySchedHtml = html; body.innerHTML = html;
  }
  function schedClock(iso) {
    var d = new Date(iso); if (isNaN(d)) return '--:--';
    var p = zParts(d); return p.hour + ':' + p.minute + (Number(p.second) ? ':' + p.second : '');
  }
  function todaySched() {
    /* B2：新壳已接管「今天的安排」时，旧合并逻辑让位给 today-schedule 模块（读 /api/tomorrow/views/today）。
       manifest 拉取失败 → TM.hasModule 返回 false → 自动回落到下面的旧逻辑，页面不会因新接口挂掉。 */
    if (window.TM && typeof window.TM.hasModule === "function" && window.TM.hasModule("today-schedule")) {
      /* lazy v4 初始化时的首次 todaySched() 只是接管：新模块在 boot 已挂载并渲染过，
         此时再 refresh 会晚于 1.2s 短缓存窗口，产生第二次 views/today。之后的用户操作/
         data-changed 仍正常 refresh。 */
      if (!todayScheduleAdopted) { todayScheduleAdopted = true; return; }
      if (typeof window.TM.refresh === "function") { window.TM.refresh("today-schedule"); }
      return;
    }
    var body = $('todaySchedBody'); if (!body || todaySchedBusy) return;
    if (base() === null) { todaySchedPaint('<p class="today-sched-state">还没连上服务，今天的安排暂时看不到。</p>'); return; }
    todaySchedBusy = true;
    var n = zParts(new Date());
    var day = n.year + '-' + pad(+n.month) + '-' + pad(+n.day);
    var dayStart = Date.parse(day + 'T00:00:00+08:00');
    var dayEnd = dayStart + 24 * 3600 * 1000;
    var wd = new Date(dayStart + 12 * 3600 * 1000).getUTCDay();
    var dayNum = +n.day;
    /* R10.3 按 Today 梳理：一个「今天的安排」时间线，三类各带标签、统一按时刻从早到晚：
       日程（events/range）+ 今天会触发的例程（routines）+ 今天到期的待办（tasks）；不再只显示日程而把例程/待办漏掉。
       已逾期待办不混进今天的时间线，只在底部给数量入口（任务页里按到期时间排）。 */
    Promise.all([api('GET', 'events/range?from=' + day + '&to=' + day), api('GET', 'tasks?limit=100'), api('GET', 'routines')]).then(function (res) {
      todaySchedBusy = false;
      var evR = res[0] || {}, taskR = res[1] || {}, rtR = res[2] || {};
      var evOk = !!(evR.ok && evR.data && evR.data.object === 'schedule' && Array.isArray(evR.data.events));
      var taskOk = !!(taskR.ok && taskR.data && Array.isArray(taskR.data.items));
      var rtOk = !!(rtR.ok && rtR.data && Array.isArray(rtR.data.items));
      if (!evOk && !taskOk && !rtOk) { todaySchedPaint('<p class="today-sched-state">今天的安排暂时没取到。</p><button type="button" class="btn btn-ghost today-sched-retry" id="todaySchedRetry">重试</button>'); return; }
      var rows = [], overdue = 0;
      if (evOk) (evR.data.events || []).forEach(function (ev) {
        if (!ev || (ev.dayKey && ev.dayKey !== day)) return;
        var sm = Date.parse(ev.start || '');
        rows.push({ kind: 'event', label: '日程', time: ev.allDay ? '全天' : schedClock(ev.start), sortMs: isFinite(sm) ? sm : dayStart, title: ev.title || '日程', loc: ev.location || '' });
      });
      if (rtOk) (rtR.data.items || []).forEach(function (x) {
        if (!x || x.enabled === false) return;
        var sc = x.schedule || {}; var am = /^(\d{1,2}):(\d{2})$/.exec(String(sc.at || '')); if (!am) return;
        var ok = false;
        if (sc.type === 'daily') ok = true;
        else if (sc.type === 'weekly') ok = Array.isArray(sc.days) && sc.days.indexOf(wd) >= 0;
        else if (sc.type === 'monthly') ok = Number(sc.day) === dayNum;
        else if (sc.type === 'once') ok = String(sc.date || '') === day;
        if (!ok) return;
        rows.push({ kind: 'routine', label: '例程', time: am[1] + ':' + am[2], sortMs: dayStart + Number(am[1]) * 3600e3 + Number(am[2]) * 60e3, title: x.title || '例程', loc: '' });
      });
      if (taskOk) (taskR.data.items || []).forEach(function (t) {
        if (!t || t.dueAt === null || t.dueAt === undefined) return;
        var disp = t.disp && typeof t.disp === 'object' ? t.disp.key : (t.disposition || t.disp || 'pending');
        if (disp === 'done' || disp === 'muted') return;
        var dm = typeof t.dueAt === 'number' ? t.dueAt : Date.parse(String(t.dueAt));
        if (!isFinite(dm)) return;
        if (dm >= dayStart && dm < dayEnd) {
          rows.push({ kind: 'task', label: '待办', time: (t.duePrecision === 'day' || t.allDay === true) ? '全天' : schedClock(dm), sortMs: dm, title: t.title || t.name || '待办', loc: '' });
        } else if (dm < dayStart && t.salience && (t.salience.phase === 'overdue' || t.salience.phase === 'due')) {
          overdue++;
        }
      });
      rows.sort(function (a, b) { if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs; var o = { event: 0, routine: 1, task: 2 }; return (o[a.kind] || 9) - (o[b.kind] || 9); });
      var html = '';
      if (!rows.length) html += '<p class="today-sched-state">今天没有安排。</p>';
      rows.forEach(function (r) {
        html += '<div class="today-sched-row k-' + r.kind + '"><span class="today-sched-time">' + esc(r.time) + '</span><span class="today-sched-kind k-' + r.kind + '">' + esc(r.label) + '</span><span class="today-sched-title">' + esc(r.title) + '</span>' + (r.loc ? '<span class="today-sched-loc">' + esc(r.loc) + '</span>' : '') + '</div>';
      });
      if (overdue > 0) html += '<button type="button" class="today-sched-more" data-goto="tasks">还有 ' + overdue + ' 件更早的已逾期待办 · 去任务页处理 →</button>';
      if (!evOk || !taskOk || !rtOk) html += '<p class="today-sched-state">部分安排暂时没取到（' + [!evOk ? '日程' : '', !rtOk ? '例程' : '', !taskOk ? '待办' : ''].filter(Boolean).join('、') + '），稍后再试。</p>';
      todaySchedPaint(html);
    });
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('#todaySchedRetry')) { todaySchedHtml = null; todaySchedPaint('<p class="today-sched-state">正在读你今天的日程…</p>'); todaySched(); return; }
    var go = e.target.closest('[data-scroll-to]');
    if (go) setTimeout(function () { var t = $(go.getAttribute('data-scroll-to')); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 120);
  });

  /* =====================================================================
     12-10 盘点 P0：后端已就绪、前端没接上的五项（+ 后台任务能停）
     ① 文件读进记忆（memory/files）② 提醒时机反馈（timing/feedback）③ 生成文件下载卡
     ④ 照见结局写回服务端（insight-board）⑤ 毕业相位（graduation）⑥ 后台任务「停下」
     ===================================================================== */
  function sheet(id, title, bodyHtml) {
    var w = $(id);
    if (!w) {
      w = document.createElement('div'); w.id = id; w.className = 'v4-sheet-wrap';
      w.innerHTML = '<div class="v4-sheet" role="dialog" aria-label="' + esc(title) + '"><div class="v4-sheet-h"><b></b><button type="button" class="v4-x" aria-label="关闭">×</button></div><div class="v4-sheet-b"></div></div>';
      document.body.appendChild(w);
      w.addEventListener('click', function (e) { if (e.target === w || e.target.closest('.v4-x')) w.classList.remove('show'); });
    }
    w.querySelector('.v4-sheet-h b').textContent = title;
    w.querySelector('.v4-sheet-b').innerHTML = bodyHtml;
    requestAnimationFrame(function () { w.classList.add('show'); });
    return w;
  }
  function closeSheet(id) { var w = $(id); if (w) w.classList.remove('show'); }

  /* ---------- ③ 生成文件下载卡：消息里的「【文件】名字｜链接」→ 卡片（标记由服务端确定性追加，随消息落库） ---------- */
  var FILE_MARK_RE = /【(文件|页面)】([^｜\n]{1,80})｜(\/api\/generate\/v1\/artifacts\/[A-Za-z0-9_-]{8,128}(?:\?dl=1)?)/g;
  function fileCards() {
    // 流式中的回复只有 .msg（没有 .bot），历史里才是 .msg.bot——统一按「不是用户发的」找
    Array.prototype.forEach.call(document.querySelectorAll('#chatBody .msg:not(.user) .bubble'), function (bubble) {
      if (bubble.dataset.v4Files || bubble.textContent.indexOf('｜/api/generate/v1/artifacts/') < 0) return;
      if (bubble.parentNode && !bubble.parentNode.querySelector('.fb-row')) return; // 还在流式输出：等这条说完（出现赞踩行）再处理，避免半截链接
      var found = [];
      var walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, null);
      var nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(function (n) {
        var t = n.nodeValue; if (t.indexOf('】') < 0) return;
        var hit = false;
        t = t.replace(FILE_MARK_RE, function (m, kind, name, url) { hit = true; found.push({ kind: kind, name: name.trim(), url: url }); return ''; });
        if (hit) n.nodeValue = t.replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
      });
      if (!found.length) return;
      bubble.dataset.v4Files = '1';
      found.forEach(function (f) {
        /* 批A 去重：artifact.created 回执卡已出（同 hash）→ 不再出文本标记卡，只出一张 */
        var hashM = /\/artifacts\/([A-Za-z0-9_-]{8,128})/.exec(f.url);
        if (hashM && bubble.parentNode && bubble.parentNode.querySelector('[data-artifact-hash="' + hashM[1] + '"]')) return;
        var page = f.kind === '页面', dl = f.url.indexOf('?dl=1') > 0;
        var card = document.createElement('div');
        card.className = 'v4-file';
        card.innerHTML = '<span class="v4-file-ic" aria-hidden="true">' + (page ? '◫' : '⤓') + '</span><span class="v4-file-n"><b>' + esc(f.name) + '</b><small>' + (page ? '可视化页面' : '生成的文件') + '</small></span>' +
          '<a class="btn btn-primary v4-file-go" href="' + esc(f.url) + '"' + (page ? ' target="_blank" rel="noopener"' : (dl ? ' download="' + esc(f.name) + '"' : '')) + '>' + (page ? '打开' : '下载') + '</a>';
        bubble.parentNode.insertBefore(card, bubble.nextSibling);
        // 交叉验证：模型曾编出假链接（404）——先核对文件真在，不在就如实标出来，不给能点的「下载」
        fetch(f.url.replace('?dl=1', ''), { method: 'HEAD', credentials: 'same-origin' }).then(function (r) {
          if (r.ok) return;
          card.classList.add('gone');
          card.querySelector('small').textContent = '这个文件不存在（没生成成功），回我「再生成」';
          var a = card.querySelector('a'); if (a) a.remove();
        }).catch(function () { /* 网络问题：保留下载按钮，点了浏览器自己报错 */ });
      });
    });
  }

  /* ---------- ① 文件：对话附件 + 读进记忆（12-10 对齐 Today / Muse） ----------
     Today：附件先上传拿 fileRef，再随消息发；输入框上方暂存、可撤回。Muse：加号里选文件，发之前能看到、能撤回。
     PDF / Word(.docx) / 纯文本都收（服务端解析，DSH 的 memory/fileParse.js）；老 .doc、图片等如实说明。 */
  var TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|log|text)$/i;
  var MAX_FILE = 100000, MAX_BYTES = 5 * 1024 * 1024, MAX_ATT = 3;
  var FILE_ERR = {
    encrypted: '这份 PDF 加了密码，读不了。去掉密码再传一次。',
    no_text: '这份文件里没有能读的文字（多半是扫描件或图片）。',
    too_large: '文件太大了，最多 5 MB。',
    text_too_large: '文字太多了（超过 10 万字），拆成几份再传。',
    unsupported: '这种格式还读不了。现在能读 PDF、Word（.docx）、PPT（.pptx）、Excel（.xlsx）、图片和纯文本；PPT/Excel 若解析失败，另存为 PDF 再传。',
    parse_failed: '这份文件打不开，可能损坏了。换一份或另存一下再传。',
    parse_timeout: '这份文件读太久了没读完，换个小一点的试试。',
    invalid_input: '文件内容和格式对不上（扩展名可能改过）。',
    limit: '记忆里的文件放满 50 份了，先删几份。',
    ocr_no_text: '这张图里没认出文字（可能是纯图片或空白图）；图里有字的话，换张清晰点的再试。',
    ocr_unavailable: '图片识文字还没配置好，先发文字；或让管理员补上 DeepSeek 密钥。',
    ocr_disabled: '图片识文字已关闭。',
    ocr_encrypted: '这份文件有密码，OCR 读不了；去掉密码再传。',
    ocr_too_large: '文件超过 OCR 上限（100 MB / 1000 页），压缩或拆分后再传。',
    ocr_timeout: 'OCR 识别超时了，换小一点的文件或稍后再试。',
    ocr_busy: 'OCR 服务忙（同时识别数已满），稍后再试。',
    ocr_balance: 'OCR 账户余额不足，暂时识别不了。',
    ocr_unsupported: '这个文件 OCR 认不出：支持 PDF、Word、PPT 和 PNG/JPEG/WebP/GIF/BMP/TIFF。',
    ocr_failed: 'OCR 识别失败，稍后再试。'
  };
  function fileKind(f) {
    var n = String((f && f.name) || ''), t = String((f && f.type) || '');
    if (/\.pdf$/i.test(n) || t === 'application/pdf') return 'pdf';
    if (/\.docx$/i.test(n) || t === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
    // 2026-12-15 材料分析：PPT（.pptx）/ Excel（.xlsx）线上走官方 Files API（服务端返回 fileRef，正文由官方解析）；
    // 本地解析不支持时服务端会如实回 unsupported，不会假装读到了。
    if (/\.pptx$/i.test(n) || t === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return 'pptx';
    if (/\.xlsx$/i.test(n) || t === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'xlsx';
    if (/\.doc$/i.test(n) || t === 'application/msword') return 'doc';
    if (/\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(n) || /^image\/(png|jpeg|webp|gif|bmp|tiff)$/.test(t)) return 'image';
    if (/\.(heic|heif|avif)$/i.test(n) || /^image\/(heic|heif|avif)$/.test(t)) return 'heic';
    if ((t && /^text\//.test(t)) || t === 'application/json' || TEXT_EXT.test(n)) return 'txt';
    return '';
  }
  var KIND_LABEL = { pdf: 'PDF', docx: 'Word', txt: '文本', image: '图片', pptx: 'PPT', xlsx: 'XLS' };
  function isTextFile(f) { return fileKind(f) === 'txt'; }
  function sizeText(n) { n = Number(n) || 0; return n >= 1048576 ? (n / 1048576).toFixed(1).replace(/\.0$/, '') + ' MB' : n >= 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : n + ' B'; }
  /** 收不了的如实说，返回 false；能收返回 true */
  function fileOk(f) {
    var k = fileKind(f);
    if (k === 'doc') { toast('老版 Word（.doc）读不了：另存为 .docx 或 PDF 再传。'); return false; }
    if (k === 'heic') { toast('HEIC/HEIF 照片 OCR 读不了：在相册里导出/另存为 JPEG 或 PNG 再传。'); return false; }
    if (!k) { toast(FILE_ERR.unsupported); return false; }
    if ((f.size || 0) > MAX_BYTES) { toast(k === 'image' ? '图片太大了，最大 5 MB。' : FILE_ERR.too_large); return false; }
    if (!f.size) { toast('这份文件是空的'); return false; }
    return true;
  }
  function fileErr(r) { var c = String((r && r.data && r.data.code) || '').replace(/^[a-z_]+\./, ''); return FILE_ERR[c] || (r && r.data && r.data.message) || '没传上，稍后再试'; }
  function readText(f) { return f.text ? f.text() : new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(String(r.result || '')); }; r.onerror = no; r.readAsText(f); }); }
  function readB64(f) { return new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { var u = String(r.result || ''); ok(u.slice(u.indexOf(',') + 1)); }; r.onerror = no; r.readAsDataURL(f); }); }
  function uploadBody(f) {
    var name = String(f.name || '文件').slice(0, 80);
    return readB64(f).then(function (b64) { return { name: name, mime: f.type || 'application/octet-stream', base64: b64 }; });
  }
  function uploadMemoryFile(f) {
    if (!fileOk(f)) return Promise.resolve(false);
    return uploadBody(f).then(function (body) {
      return api('POST', 'memory/files', body).then(function (r) {
        if (!r.ok) { toast(fileErr(r)); return false; }
        toast('在读「' + body.name + '」了，读完会把和你有关的事记下来，拿不准的先问你');
        memFiles(true);
        return true;
      });
    }).catch(function () { toast('这份文件读不出来，换一份试试'); return false; });
  }

  /* 对话附件：输入框上方一排小条（名字 · 格式 · 大小 · 状态 · ×），先上传、发的时候只带 fileId */
  var ATT = [], attSeq = 0;
  function attBar() {
    var bar = $('v4AttBar');
    if (!bar) {
      var form = $('composer'), pill = form && form.querySelector('.composer-pill'); if (!pill) return null;
      bar = document.createElement('div'); bar.id = 'v4AttBar'; bar.className = 'v4-att-bar'; bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', '要发的附件'); bar.setAttribute('aria-live', 'polite');
      form.insertBefore(bar, pill);
      bar.addEventListener('click', function (e) {
        var x = e.target.closest('[data-att-x]');
        if (x) { // 撤回：还没发出的副本服务端也删掉（不留全文到 7 天过期）
          var hadFocus = bar.contains(document.activeElement);
          ATT.filter(function (a) { return String(a.id) === x.dataset.attX && a.fileId; }).forEach(function (a) { api('DELETE', 'conversations/files/' + encodeURIComponent(a.fileId)); });
          ATT = ATT.filter(function (a) { return String(a.id) !== x.dataset.attX; }); attRender();
          if (hadFocus) { var nx = bar.querySelector('[data-att-x]'); if (nx) nx.focus(); else { var ci = $('composerInput'); if (ci) ci.focus(); } }
          return;
        }
        var m = e.target.closest('[data-att-mem]');
        if (m) { var a = ATT.filter(function (y) { return String(y.id) === m.dataset.attMem; })[0]; if (a) { m.disabled = true; uploadMemoryFile(a.file).then(function (ok) { m.textContent = ok ? '在读进记忆' : '读进记忆'; m.disabled = !!ok; }); } }
      });
    }
    return bar;
  }
  function chipHtml(name, kind, bytes, state, extra) {
    return '<span class="v4-att-ic" aria-hidden="true">' + (KIND_LABEL[kind] ? esc(KIND_LABEL[kind]).slice(0, 4) : '文件') + '</span>' +
      '<span class="v4-att-n"><b>' + esc(name) + '</b><small' + (state === 'bad' ? ' class="bad"' : '') + '>' + extra + '</small></span>';
  }
  function attRender() {
    var bar = attBar(); if (!bar) return;
    bar.hidden = !ATT.length;
    bar.innerHTML = ATT.map(function (a) {
      var extra = a.status === 'up' ? '正在读…' : a.status === 'bad' ? esc(a.err) : esc((KIND_LABEL[a.kind] || '文件') + ' · ' + sizeText(a.bytes) + (a.kind === 'image' && a.chars ? ' · 认出 ' + a.chars + ' 字' : '') + (a.truncated ? ' · 太长，只读开头' : ''));
      return '<div class="v4-att' + (a.status === 'bad' ? ' bad' : '') + '">' + chipHtml(a.name, a.kind, a.bytes, a.status, extra) +
        (a.status === 'ok' ? '<button type="button" class="v4-att-mem" data-att-mem="' + a.id + '">读进记忆</button>' : '') +
        '<button type="button" class="v4-att-x" data-att-x="' + a.id + '" aria-label="移除 ' + esc(a.name) + '">×</button></div>';
    }).join('');
    try { var sb = $('sendBtn'), ci = $('composerInput'); if (sb && ci && !sb.classList.contains('stop')) sb.classList.toggle('idle', !ci.value.trim() && !attReady()); } catch (e) {}
  }
  function attReady() { return ATT.some(function (a) { return a.status === 'ok'; }); }
  function attach(f) {
    if (!fileOk(f)) return;
    if (ATT.length >= MAX_ATT) { toast('一次最多带 ' + MAX_ATT + ' 份文件'); return; }
    var a = { id: ++attSeq, file: f, name: String(f.name || '文件').slice(0, 80), kind: fileKind(f), bytes: f.size || 0, status: 'up' };
    ATT.push(a); attRender();
    uploadBody(f).then(function (body) { return api('POST', 'conversations/files', body); }).then(function (r) {
      if (ATT.indexOf(a) < 0) { // 读的时候已经撤掉了：服务端刚存下的副本也删掉
        if (r && r.ok && r.data && r.data.file && r.data.file.fileId) api('DELETE', 'conversations/files/' + encodeURIComponent(r.data.file.fileId));
        return;
      }
      if (!r.ok || !r.data || !r.data.file) { a.status = 'bad'; a.err = fileErr(r); }
      else { a.status = 'ok'; a.fileId = r.data.file.fileId; a.kind = r.data.file.format || a.kind; a.bytes = r.data.file.bytes || a.bytes; a.chars = r.data.file.chars || 0; a.pages = r.data.file.pages || 0; a.truncated = !!r.data.file.truncated; }
      attRender();
    }).catch(function () { if (ATT.indexOf(a) < 0) return; a.status = 'bad'; a.err = '没传上，稍后再试'; attRender(); });
    var ci = $('composerInput'); if (ci) ci.focus();
  }
  window.__v4AttachReady = attReady;

  /* ---------- 「这次聊天不记」（12-10，对齐 Today「无痕对话不进记忆」）：按对话记开关；开着时这几句照常显示，
     但不进记忆、日记、卡片素材；说「记住…」的照样记。开关放在「+」里，开着时输入框上方一行提示可随时关。 ---------- */
  var NM_KEY = 'tm-nomem';
  function nmMap() { try { return JSON.parse(localStorage.getItem(NM_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function curConv() { try { return (window.TomorrowLocal && window.TomorrowLocal.active && window.TomorrowLocal.active()) || 'main'; } catch (e) { return 'main'; } }
  function nmOn(conv) { return !!nmMap()[conv || curConv()]; }
  function nmSet(on) {
    var m = nmMap(), c = curConv();
    if (on) m[c] = 1; else delete m[c];
    try { localStorage.setItem(NM_KEY, JSON.stringify(m)); } catch (e) {}
    nmRender();
    // 以服务端为准（换设备也生效）；没存上就退回原状并说明
    api('POST', 'conversations/nomemory', { conversationId: c, on: !!on }).then(function (r) {
      if (r.ok) return;
      var mm = nmMap(); if (on) delete mm[c]; else mm[c] = 1;
      try { localStorage.setItem(NM_KEY, JSON.stringify(mm)); } catch (e) {}
      nmRender(); toast('没切换成功，稍后再试');
    });
    toast(on ? '这次聊天不记了（明说「记住…」的照样记）' : '恢复了：接下来说的会照常记');
  }
  window.__v4NoMem = function (conv, userWrap) { var on = nmOn(conv); if (on && userWrap) { try { userWrap.setAttribute('data-nomem', '1'); } catch (e) {} } return on ? true : undefined; };
  function nmRender() {
    var form = $('composer'), pill = form && form.querySelector('.composer-pill'); if (!pill) return;
    var bar = $('v4NoMemBar');
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'v4NoMemBar'; bar.className = 'v4-nomem-bar';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      bar.innerHTML = '<span><b>这次聊天不记</b>不进记忆、日记和卡片</span><button type="button" data-nm-off aria-label="恢复记忆（关掉这次聊天不记）">恢复</button>';
      form.insertBefore(bar, pill);
      bar.addEventListener('click', function (e) {
        if (!e.target.closest('[data-nm-off]')) return;
        nmSet(false);
        var ci = $('composerInput'); if (ci) ci.focus();
      });
    }
    var on = nmOn();
    bar.hidden = !on;
    var btn = $('v4NoMemBtn'); if (btn) { btn.setAttribute('aria-pressed', on ? 'true' : 'false'); btn.querySelector('span').textContent = on ? '恢复记忆' : '这次聊天不记'; }
  }
  /* ---------- 记忆时效对他可见（12-10）：可能已经变了的条目标「可能已变」，给「还在 / 不做了」 ---------- */
  var staleMap = {}, staleBusy = false;
  function memStaleDecorate() {
    Array.prototype.forEach.call(document.querySelectorAll('#page-memory .mem-item[data-fact-id]'), function (row) {
      var st = staleMap[row.getAttribute('data-fact-id')];
      var old = row.querySelector('.v4-stale');
      if (!st) { if (old) old.remove(); return; }
      if (old) return;
      var el = document.createElement('div'); el.className = 'v4-stale';
      el.setAttribute('role', 'group');
      el.setAttribute('aria-label', '这条记忆可能已经变了');
      el.innerHTML = '<span>' + esc(st.reason === 'date_passed' ? '说的日子已经过了' : st.weeks + ' 周前说的，可能已经变了') + '</span>' +
        '<button type="button" data-stale-yes aria-label="还在：这条记忆还准">还在</button><button type="button" data-stale-no aria-label="不做了：移到已过时，能找回">不做了</button>';
      el.addEventListener('click', function (e) {
        var yes = e.target.closest('[data-stale-yes]'), no = e.target.closest('[data-stale-no]'); if (!yes && !no) return;
        e.stopPropagation();
        var hadFocus = el.contains(document.activeElement);
        api('POST', 'memory/stale', { factId: row.getAttribute('data-fact-id'), still: !!yes }).then(function (r) {
          if (!r.ok) { toast('没记上，稍后再试'); return; }
          delete staleMap[row.getAttribute('data-fact-id')]; el.remove();
          if (hadFocus) { var pg = $('page-memory'); if (pg) { pg.setAttribute('tabindex', '-1'); try { pg.focus(); } catch (e2) {} } }
          toast(yes ? '好，记着这事还在' : '好，这条移到「已过时」了（能找回）');
          if (no && typeof window.__tmRefreshMain === 'function') window.__tmRefreshMain(['page-memory']);
        });
      });
      row.appendChild(el);
    });
  }
  /* ---------- 记忆主题分组 + 目标（12-11；补强：按主题分组展示，目标置顶） ----------
     数据来自 GET /api/tomorrow/memory/topics：goals（你一直在追的）+ groups（主题计数）+ byFact（每条的主题/目标）。
     做法：目标行先成一组，其余按主题分组；每组前插一行组标题；点主题只筛这一类（再点回全部）。
     幂等：DOM 已是目标顺序时不再动（MutationObserver 观察同一容器，重复写入会自激）。 */
  var topicData = null, topicBusy = false, topicFilter = '', topicError = false;
  function you(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); }
  /* 分类图标：内联 SVG（描边、currentColor），不引图标库；未知主题用通用标签图标兜底 */
  var TOPIC_ICONS = {
    '家人朋友': '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5S13.9 16 14.5 19"/><circle cx="17" cy="9" r="2.6"/><path d="M16.5 14.7c2.2.2 3.6 1.6 4 4.3"/>',
    '工作': '<rect x="3" y="7.5" width="18" height="12" rx="2.5"/><path d="M9 7.5V6a3 3 0 0 1 3-3v0a3 3 0 0 1 3 3v1.5M3 13h18"/>',
    '学习成长': '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.7A1.7 1.7 0 0 0 5 19.7V4.5Z"/><path d="M5 18V4.5M19 18H6.7A1.7 1.7 0 0 0 5 19.7"/>',
    '健康运动': '<path d="M3 12h4l2.5-6 4 12L16 12h5"/>',
    '饮食': '<path d="M6 3v7a2 2 0 0 0 2 2v9M6 3v4M10 3v4M8 3v18" transform="translate(-1 0)"/><path d="M17 3c-1.7 1.2-2.5 3.4-2.5 6 0 2 .8 3 2.5 3v9"/>',
    '出行旅行': '<path d="M10.5 13.5 3 11l1.5-1.5 6 .5L15 4.5a2.1 2.1 0 0 1 3 3L13.5 12l.5 6L12.5 19.5l-2-6Z"/>',
    '兴趣爱好': '<path d="m12 4 1.8 4.6L18.5 10l-4.7 1.4L12 16l-1.8-4.6L5.5 10l4.7-1.4L12 4Z"/><path d="M19 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z"/>',
    '居住生活': '<path d="m4 11 8-7 8 7"/><path d="M6.5 9.5V20h11V9.5M10 20v-5h4v5"/>',
    '钱和消费': '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/>',
    '日程安排': '<rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    '其他': '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
    '未归类': '<path d="M4 4h7l9 9-7 7-9-9V4Z"/><circle cx="8.5" cy="8.5" r="1.6"/>'
  };
  function topicIcon(topic) {
    var d = TOPIC_ICONS[topic] || TOPIC_ICONS['未归类'];
    return '<span class="mem-cat-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg></span>';
  }
  function topicsBox() {
    var pg = $('page-memory'); if (!pg) return null;
    var box = $('v4MemTopics');
    if (!box) {
      box = document.createElement('section');
      box.id = 'v4MemTopics'; box.className = 'mem-topics'; box.setAttribute('aria-label', '你一直在追的和按主题看记忆');
      var profile = $('memProfileCard');
      if (profile && profile.parentNode === pg) pg.insertBefore(box, profile.nextSibling);
      else pg.insertBefore(box, pg.firstChild);
    }
    return box;
  }
  function topicsState(html) {
    var box = topicsBox(); if (!box) return;
    box.setAttribute('aria-busy', 'false');
    if (box.getAttribute('data-html') !== html) { box.setAttribute('data-html', html); box.innerHTML = html; bindTopicsBox(box); }
  }
  function bindTopicsBox(box) {
    box.onclick = function (e) {
      if (e.target.closest('[data-topic-retry]')) { memTopics(); return; }
      var b = e.target.closest('[data-topic]'); if (!b) return;
      var t = b.getAttribute('data-topic'); topicFilter = topicFilter === t ? '' : t;
      memTopicsDecorate();
      var again = box.querySelector('[data-topic="' + t.replace(/"/g, '') + '"]'); if (again) again.focus();
    };
  }
  function memTopicsDecorate() {
    var pg = $('page-memory'); var list = $('factList'); if (!pg || !list || !topicData) return;
    var byFact = topicData.byFact || {};
    /* 后端 byFact 只写有 topic/goal 的事实：缺失或 topic 为空就是「未归类」，
       与 groups 的未归类计数同一口径，不能把这类行全藏掉。 */
    var topicOf = function (row) {
      var t = byFact[row.getAttribute('data-fact-id')];
      return t && t.topic ? t.topic : '未归类';
    };
    var rows = Array.prototype.slice.call(list.querySelectorAll('.mem-item[data-fact-id]'));
    rows.forEach(function (row) {
      var t = byFact[row.getAttribute('data-fact-id')];
      var chip = row.querySelector('.v4-topic');
      if (t && !chip) { chip = document.createElement('span'); chip.className = 'v4-topic'; chip.textContent = (t.goal ? '目标 · ' : '') + (t.topic || ''); row.insertBefore(chip, row.firstChild); }
      row.hidden = !!topicFilter && topicOf(row) !== topicFilter;
    });
    /* 网格计数随分类过滤更新：renderFacts 记下当前来源的条数，这里扣掉被分类藏起的远端行，
       本地行（无 data-fact-id，不参与分类过滤）仍计在内。 */
    var countEl = $('memGridCount');
    if (countEl && rows.length) {
      var hiddenRows = rows.filter(function (row) { return row.hidden; }).length;
      var baseCount = parseInt(countEl.getAttribute('data-base-count'), 10);
      var visibleCount = isNaN(baseCount) ? rows.length - hiddenRows : Math.max(0, baseCount - hiddenRows);
      /* 只在变化时写：page-memory 有 MutationObserver 观察 childList，
         无条件写 textContent 会自激死循环（记忆页卡死）。 */
      var countText = visibleCount + ' 条';
      if (countEl.textContent !== countText) countEl.textContent = countText;
    }
    /* 分组标题（只在不过滤时出现）：按主题分，目标也归到它自己的主题下，
       这样组标题条数、分类瓷砖 count、点开分类看到的条数三处一致；
       「你一直在追的」仍在上方单列目标，不丢层级。 */
    var groupOf = topicOf;
    var plan = [];
    if (!topicFilter && rows.length) {
      var order = [], groups = {};
      rows.forEach(function (row) { var k = groupOf(row); if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(row); });
      // 目标最前；其余按接口给的 groups 顺序（TOPICS 词表序 + 未归类最后），接口没给的按出现顺序补后
      var rank = {}; (topicData.groups || []).forEach(function (g, i) { rank[g.topic] = i; });
      order.sort(function (a, b) {
        var ra = rank[a] == null ? 999 : rank[a], rb = rank[b] == null ? 999 : rank[b];
        return ra - rb;
      });
      order.forEach(function (k) {
        plan.push({ h: k + ' · ' + groups[k].length + ' 条' });
        groups[k].forEach(function (row) { plan.push({ row: row }); });
      });
    } else {
      rows.forEach(function (row) { plan.push({ row: row }); });
    }
    /* 分类 + 来源叠加后一张卡都没有时，说清楚并给出口，不留一片空白 */
    var visibleRows = rows.filter(function (row) { return !row.hidden; });
    var emptyNote = list.querySelector('.v4-mt-empty');
    if (topicFilter && rows.length && !visibleRows.length) {
      if (!emptyNote) {
        emptyNote = document.createElement('p');
        emptyNote.className = 'empty-note v4-mt-empty';
        emptyNote.textContent = '这个来源里还没有「' + topicFilter + '」的记忆。换个来源，或者再点一次分类看全部。';
        list.appendChild(emptyNote);
      }
    } else if (emptyNote) emptyNote.remove();
    var current = Array.prototype.slice.call(list.children).filter(function (el) {
      return el.classList && (el.classList.contains('mem-item') || el.classList.contains('v4-mt-group'));
    });
    var same = current.length === plan.length && plan.every(function (it, i) {
      return it.row ? current[i] === it.row : (current[i].classList.contains('v4-mt-group') && current[i].textContent === it.h);
    });
    if (!same) {
      Array.prototype.forEach.call(list.querySelectorAll('.v4-mt-group'), function (h) { h.remove(); });
      var frag = document.createDocumentFragment();
      plan.forEach(function (it) {
        if (it.row) frag.appendChild(it.row);
        else { var h = document.createElement('p'); h.className = 'v4-mt-group'; h.setAttribute('role', 'presentation'); h.textContent = it.h; frag.appendChild(h); }
      });
      list.appendChild(frag);
    }
    var goalsList = topicData.goals || [], groupsList = topicData.groups || [];
    if (!goalsList.length && !groupsList.length) {
      topicsState('');
      return;
    }
    var goals = goalsList.slice(0, 5).map(function (g) {
      var why = g.reason ? '<span class="v4-mt-why">' + esc(you(g.reason)) + '</span>' : '';
      return '<li><span class="mem-goal-tx">' + esc(you(g.text).slice(0, 60)) + '</span>' + why + '</li>';
    }).join('');
    var cats = groupsList.map(function (g) {
      var on = topicFilter === g.topic;
      return '<button type="button" class="mem-cat' + (on ? ' on' : '') + '" data-topic="' + esc(g.topic) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + esc(g.topic) + '，' + g.count + ' 条' + (on ? '，正在看，再点一次看全部' : '') + '">' +
        topicIcon(g.topic) + '<span class="mem-cat-name">' + esc(g.topic) + '</span><span class="mem-cat-n">' + g.count + '</span></button>';
    }).join('');
    var html = (goals ? '<div class="mem-goals"><p class="mem-sec-h">你一直在追的</p><ul class="v4-mt-goals">' + goals + '</ul></div>' : '') +
      '<p class="mem-sec-h">按主题看' + (topicFilter ? '<span class="mem-sec-note">正在看「' + esc(topicFilter) + '」，再点一次看全部</span>' : '') + '</p>' +
      '<div class="mem-cats">' + cats + '</div>' +
      (topicError ? '<p class="mem-state mem-state-err">分类刚刚没刷新成功，先看上次的。<button type="button" class="mem-retry" data-topic-retry>再试一次</button></p>' : '');
    topicsState(html);
  }
  function memTopics() {
    if (topicBusy) return; topicBusy = true;
    if (!topicData) {
      var box = topicsBox();
      if (box) box.setAttribute('aria-busy', 'true');
    }
    api('GET', 'memory/topics').then(function (r) {
      topicBusy = false;
      if (r.ok && r.data && (Array.isArray(r.data.groups) || Array.isArray(r.data.goals))) {
        topicError = false; topicData = r.data; memTopicsDecorate();
      } else {
        topicError = true;
        if (topicData) memTopicsDecorate();
        else topicsState('<p class="mem-state">分类暂时没取到，你的记忆都还在下面。</p><button type="button" class="mem-retry" data-topic-retry>再试一次</button>');
      }
    });
  }
  /* ---------- 记忆完整变更记录（12-11，对齐 Today「完整变更记录」）：记忆页底部可展开，打开时才拉 ---------- */
  var LOG_KIND = { create: '记下', update: '改成', nightly: '夜间整理', superseded: '过时', merged: '合并', task_done: '任务带走', restored: '恢复', topic: '归类', deleted: '删了一条' };
  function memChangeLog() {
    var pg = $('page-memory'); if (!pg || $('v4MemLog')) return;
    var d = document.createElement('details'); d.id = 'v4MemLog'; d.className = 'v4-memlog';
    d.innerHTML = '<summary>变更记录（每条记忆什么时候、因为什么变的）</summary><ol class="v4-memlog-list" aria-live="polite"><li>正在读…</li></ol>';
    d.addEventListener('toggle', function () {
      if (!d.open) return;
      api('GET', 'memory/changelog?limit=60').then(function (r) {
        var ol = d.querySelector('ol'); var items = (r.ok && r.data && r.data.items) || [];
        if (!r.ok) { ol.innerHTML = '<li>没读到，稍后再试</li>'; return; }
        if (!items.length) { ol.innerHTML = '<li>还没有变更</li>'; return; }
        ol.innerHTML = items.map(function (x) {
          var when = String(x.at || '').slice(5, 16).replace('T', ' ');
          var body = x.kind === 'deleted' ? '（内容已删除，不保留）' : esc(String(x.text || '').replace(/^用户(的)?/, '你').slice(0, 60));
          return '<li><span class="v4-memlog-at">' + esc(when) + '</span> <b>' + esc(LOG_KIND[x.kind] || x.kind) + '</b> ' + body + (x.why && x.kind !== 'deleted' ? '<span class="v4-memlog-why">（' + esc(String(x.why).slice(0, 60)) + '）</span>' : '') + '</li>';
        }).join('');
      });
    });
    pg.appendChild(d);
  }
  function memStale() {
    memChangeLog();
    if (staleBusy) return; staleBusy = true;
    api('GET', 'memory/stale').then(function (r) {
      staleBusy = false;
      staleMap = {}; ((r.ok && r.data && r.data.items) || []).forEach(function (x) { staleMap[x.factId] = x; });
      memStaleDecorate();
    });
  }

  /* ---------- 打扰预算对他可见、可恢复（12-10）：系统替他做的「少打扰」决定摆到「我的」页，点一下恢复 ---------- */
  function focusMinePage() {
    var pg = $('page-mine'); if (!pg) return;
    pg.setAttribute('tabindex', '-1');
    try { pg.focus(); } catch (e) {}
  }
  function interruptRow() {
    var page = $('page-mine'); if (!page) return;
    api('GET', 'settings/interrupt').then(function (r) {
      var box = $('v4Interrupt');
      if (!r.ok || !r.data || r.data.level === 'normal') {
        if (box) { if (box.contains(document.activeElement)) focusMinePage(); box.remove(); }
        return;
      }
      if (!box) {
        box = document.createElement('section'); box.id = 'v4Interrupt'; box.className = 'card v4-interrupt';
        box.setAttribute('role', 'region');
        box.setAttribute('aria-labelledby', 'v4IntTitle');
        box.setAttribute('aria-live', 'polite');
        var prof = page.querySelector('.profile'); page.insertBefore(box, prof ? prof.nextSibling : page.firstChild);
        box.addEventListener('click', function (e) {
          if (!e.target.closest('[data-int-reset]')) return;
          api('POST', 'settings/interrupt', { reset: true }).then(function (x) { toast(x.ok ? '恢复正常了：提醒和卡片按原来的量给' : '没恢复成功，稍后再试'); interruptRow(); });
        });
      }
      var d = r.data;
      box.innerHTML = '<div class="v4-int-t"><b id="v4IntTitle">最近少打扰你了</b><button type="button" class="btn btn-ghost" data-int-reset aria-label="恢复正常打扰量（提醒和卡片）">恢复正常</button></div>' +
        '<p>每天最多主动提醒 ' + esc(String(d.pushCap)) + ' 次、每批 ' + esc(String(d.cardsPerBatch)) + ' 张卡（你定的到点提醒不受影响）。' +
        (d.why && d.why.length ? '原因：' + esc(d.why.join('；')) + '。' : '') + '</p>';
    });
  }

  /* ---------- 情境引导（S6 A4 动态化）：文案由 /api/tomorrow/suggestions 的 tips 下发，public 不再硬编码 TIPS 数组 ----------
     - trigger:'state'（有 pending / 材料缺口时由服务端按 owner 真实计数生成）：用户聚焦或开始输入时一次性提示；
     - trigger:'attach' | 'nomem'：输入命中本地关键词时提示（保留「附件 / 这次不记」两条能力引导）；
     每条一辈子只出一次（tm-tips-seen）、可关闭、12s 自动收起；失败/无数据不出假提示，不打断输入。 */
  var TIP_KEY = 'tm-tips-seen';
  var tipItems = [];
  var tipLoadTries = 0;
  var TIP_TRIGGERS = {
    attach: /pdf|PDF|word|Word|文档|文件|简历|合同|截图|照片里|图片里/,
    nomem: /别记|不要记|不用记|保密|隐私|别存|不想被记住/
  };
  function loadTipItems() {
    if (typeof window.__tmnTipsFetch === 'function') {
      window.__tmnTipsFetch().then(function (list) {
        if (!Array.isArray(list)) return;
        tipItems = list.filter(function (t) { return t && typeof t.id === 'string' && t.id && typeof t.text === 'string' && t.text; });
      });
      return;
    }
    if (tipLoadTries++ < 20) setTimeout(loadTipItems, 250); /* inspiration 脚本 defer 在后，等它暴露 helper */
  }
  function tipsSeen() { try { return JSON.parse(localStorage.getItem(TIP_KEY) || '[]') || []; } catch (e) { return []; } }
  function tipShow(t) {
    var form = $('composer'), pill = form && form.querySelector('.composer-pill'); if (!pill || $('v4TipBar')) return;
    var bar = document.createElement('div'); bar.id = 'v4TipBar'; bar.className = 'v4-tip-bar'; bar.setAttribute('role', 'note'); bar.setAttribute('aria-live', 'polite');
    bar.innerHTML = '<span></span><button type="button" aria-label="知道了">知道了</button>';
    bar.querySelector('span').textContent = t.text;
    bar.querySelector('button').addEventListener('click', function () { bar.remove(); });
    form.insertBefore(bar, pill);
    try { var seen = tipsSeen(); seen.push(t.id); localStorage.setItem(TIP_KEY, JSON.stringify(seen)); } catch (e) {}
    setTimeout(function () { if (bar.parentNode) bar.remove(); }, 12000);
  }
  function showTipFor(t) {
    if (!t || !t.id || !t.text || tipsSeen().indexOf(t.id) >= 0) return false;
    tipShow(t); return true;
  }
  function showStateTip() {
    for (var i = 0; i < tipItems.length; i += 1) {
      var t = tipItems[i];
      if (t.trigger !== 'state' || tipsSeen().indexOf(t.id) >= 0) continue;
      if (showTipFor(t)) return true;
    }
    return false;
  }
  function tipsStart() {
    var ci = $('composerInput'); if (!ci || ci.dataset.v4Tips) return; ci.dataset.v4Tips = '1';
    loadTipItems();
    ci.addEventListener('input', function () {
      var v = ci.value || ''; if (v.length < 2) return;
      if (showStateTip()) return; /* 状态型优先：待确认记忆 / 材料缺口（只出一次） */
      for (var i = 0; i < tipItems.length; i += 1) {
        var t = tipItems[i];
        var re = TIP_TRIGGERS[t.trigger];
        if (!re || tipsSeen().indexOf(t.id) >= 0 || !re.test(v)) continue;
        if (t.trigger === 'attach' && ATT.length) continue; // 已经在带附件了
        if (t.trigger === 'nomem' && nmOn()) continue; // 已经开着了
        if (showTipFor(t)) break;
      }
    });
    /* 状态型提示不依赖关键词：用户聚焦输入框、准备说话时给一次（不抢焦点、不打断输入；无数据/未加载则不出） */
    ci.addEventListener('focus', function () { setTimeout(function () { if (!$('v4TipBar')) showStateTip(); }, 180); });
  }
  window.__v4TipsSeen = tipsSeen;
  // 其它页面的一次性引导：往期简报第一次出现时提示怎么翻（每条一辈子一次）
  function pageTips() {
    var seen = tipsSeen();
    var hist = $('tckHistory');
    if (hist && !hist.hidden && seen.indexOf('history') < 0 && !hist.querySelector('.v4-tip-inline')) {
      var t = document.createElement('p'); t.className = 'v4-tip-inline'; t.textContent = '以前的简报都在这里，点开看；越往前越多就点「更早的简报」。';
      var h = hist.querySelector('h2'); hist.insertBefore(t, h ? h.nextSibling : hist.firstChild);
      try { seen.push('history'); localStorage.setItem(TIP_KEY, JSON.stringify(seen)); } catch (e) {}
    }
  }

  // 打开页面时从服务端同步开关（另一台设备开的「不记」这里也显示）
  function nmSync() {
    api('GET', 'conversations/nomemory').then(function (r) {
      if (!r.ok || !r.data || !Array.isArray(r.data.items)) return;
      var m = {}; r.data.items.forEach(function (c) { m[c] = 1; });
      try { localStorage.setItem(NM_KEY, JSON.stringify(m)); } catch (e) {}
      nmRender();
    });
  }
  function nmStart() {
    var menu = $('plusMenu'); if (!menu || $('v4NoMemBtn')) return;
    var b = document.createElement('button'); b.type = 'button'; b.id = 'v4NoMemBtn'; b.setAttribute('aria-pressed', 'false');
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.2 2.3-2.4 3.6M6.4 6.4C4.3 7.8 2.7 9.9 2 12c1 2.5 5 7 10 7 1.8 0 3.4-.5 4.8-1.3"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg><span>这次聊天不记</span>';
    b.addEventListener('click', function () { var mm = $('plusMenu'); if (mm) mm.hidden = true; nmSet(!nmOn()); });
    menu.appendChild(b);
    nmRender();
    nmSync();
    // 换对话（主对话 / 旁聊）时按那个对话的开关显示
    document.addEventListener('click', function (e) { if (e.target.closest('[data-conv],[data-conv-id],.conv-item,#newConvBtn')) setTimeout(nmRender, 80); });
  }
  /** 发送前：有文件还在读 → 先等（返回空串不发）；只带文件不打字 → 「帮我看看这份文件」 */
  window.__v4ComposerText = function (v) {
    if (ATT.some(function (a) { return a.status === 'up'; })) { toast('文件还在读，读好再发'); return ''; }
    if (!v && attReady()) return '帮我看看这份文件';
    return v;
  };
  /** chatTurn 发请求时取走：读好的 fileId；在这条用户消息下画上附件小条；读失败的留在输入框上方 */
  window.__v4TakeAttach = function (userWrap) {
    var ok = ATT.filter(function (a) { return a.status === 'ok'; });
    if (!ok.length) { var prev = userWrap && userWrap.dataset && userWrap.dataset.v4Att; return prev ? prev.split(',') : undefined; } // 同一轮重试：沿用这条消息当时带的
    ATT = ATT.filter(function (a) { return a.status !== 'ok'; }); attRender();
    var ids = ok.map(function (a) { return a.fileId; });
    if (userWrap) {
      try { userWrap.dataset.v4Att = ids.join(','); } catch (e) {}
      var bubble = userWrap.querySelector('.bubble');
      ok.forEach(function (a) { userChip(userWrap, bubble, a.name, KIND_LABEL[a.kind] || '文件', sizeText(a.bytes)); });
    }
    return ids;
  };
  function userChip(wrap, bubble, name, label, size) {
    var c = document.createElement('div'); c.className = 'v4-att v4-att-sent';
    c.innerHTML = chipHtml(name, ({ PDF: 'pdf', Word: 'docx', '文本': 'txt', '图片': 'image', PPT: 'pptx', XLS: 'xlsx' })[label] || '', 0, 'ok', esc(label + ' · ' + size));
    wrap.insertBefore(c, bubble ? bubble.nextSibling : null);
  }
  /* 历史里的用户消息：「〔附件：名 · PDF · 1.2 MB〕」那一行画成附件小条（对话记录里只存这一行，不存文件全文） */
  var ATT_MARK_RE = /\n?〔附件：([^〔〕\n]{1,80}) · (PDF|Word|文本|图片|PPT|XLS|文件) · ([0-9.]+ (?:MB|KB|B))〕/g;
  function attHistory() {
    Array.prototype.forEach.call(document.querySelectorAll('#chatBody .msg.user .bubble'), function (bubble) {
      if (bubble.dataset.v4Att || bubble.textContent.indexOf('〔附件：') < 0) return;
      var found = [];
      var walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, null), nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(function (n) {
        if (n.nodeValue.indexOf('〔附件：') < 0) return;
        n.nodeValue = n.nodeValue.replace(ATT_MARK_RE, function (m, name, label, size) { found.push([name, label, size]); return ''; }).replace(/\s+$/, '');
      });
      if (!found.length) return;
      bubble.dataset.v4Att = '1';
      var wrap = bubble.parentNode;
      found.reverse().forEach(function (x) { userChip(wrap, bubble, x[0], x[1], x[2]); });
    });
  }
  var memFileInput = null, memFilePoll = null, mfOpen = {}; // mfOpen：展开着的文件，后台刷新后保持展开
  function pickMemoryFile() {
    if (!memFileInput) {
      memFileInput = document.createElement('input');
      memFileInput.type = 'file'; memFileInput.hidden = true; memFileInput.accept = '.pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.log,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown,text/csv,image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff';
      document.body.appendChild(memFileInput);
      memFileInput.addEventListener('change', function () { var f = memFileInput.files && memFileInput.files[0]; memFileInput.value = ''; if (f) uploadMemoryFile(f); });
    }
    memFileInput.click();
  }
  function fileStatus(x) {
    if (x.status === 'reading') return '正在读…';
    if (x.status === 'failed') return x.error === 'interrupted' ? '读到一半中断了，删掉重传一次' : '没读成，删掉重传一次';
    var bits = [x.format && KIND_LABEL[x.format] ? KIND_LABEL[x.format] + (x.bytes ? ' ' + sizeText(x.bytes) : '') : '', '记下 ' + (x.remembered || 0) + ' 条'].filter(Boolean);
    if (x.pendingAdded) bits.push(x.pendingAdded + ' 条等你确认');
    if (x.truncated) bits.push('只读了开头');
    return bits.join(' · ');
  }
  function memFiles(force) {
    var mem = $('page-memory'); if (!mem) return;
    var box = $('v4MemFiles');
    if (!box) {
      box = document.createElement('section');
      box.id = 'v4MemFiles'; box.className = 'card v4-mf';
      var more = $('memMore'); mem.insertBefore(box, more || null);
      box.addEventListener('click', onMemFileClick);
    }
    api('GET', 'memory/files').then(function (r) {
      var items = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : null;
      var head = '<div class="v4-mf-h"><b>从文件里记</b><button type="button" class="btn btn-ghost" data-mf-add>选一个文件</button></div>';
      if (!items) { box.innerHTML = head + '<p class="v4-muted" style="text-align:left">' + (r.data && r.data.code === 'memory_files.disabled' ? '这个功能还没开启。' : '暂时没取到，网络好了会自动补上。') + '</p>'; return; }
      box.innerHTML = head + (items.length ? items.map(function (x) {
        return '<div class="v4-mf-row" data-mf="' + esc(x.fileId) + '"><button type="button" class="v4-mf-n" data-mf-open="' + esc(x.fileId) + '"><b>' + esc(x.name) + '</b><small' + (x.status === 'failed' ? ' class="bad"' : '') + '>' + esc(fileStatus(x)) + '</small></button>' +
          '<button type="button" class="btn btn-ghost v4-mf-del" data-mf-del="' + esc(x.fileId) + '">删除</button><div class="v4-mf-facts" hidden></div></div>';
      }).join('') : '<p class="v4-muted" style="text-align:left">传一份 PDF、Word、图片或纯文本（简历、笔记、计划、截图…），我读完把和你有关的事记下来；拿不准的先给你确认。</p>');
      Object.keys(mfOpen).forEach(function (id) { var btn = box.querySelector('[data-mf-open="' + id + '"]'); if (btn) showFileFacts(btn); else delete mfOpen[id]; });
      var reading = items.some(function (x) { return x.status === 'reading'; });
      if (memFilePoll) { clearTimeout(memFilePoll); memFilePoll = null; }
      if (reading) memFilePoll = setTimeout(function () { memFiles(); if (typeof window.__tmRefreshMain === 'function') window.__tmRefreshMain(['page-memory']); }, 4000);
    });
  }
  function onMemFileClick(e) {
    if (e.target.closest('[data-mf-add]')) { pickMemoryFile(); return; }
    var del = e.target.closest('[data-mf-del]');
    if (del) {
      if (!window.confirm('删掉这份文件？从它记下、你没改过的条目也会一起删。')) return;
      api('DELETE', 'memory/files/' + encodeURIComponent(del.dataset.mfDel)).then(function (r) {
        toast(r.ok ? '删了' + (r.data && r.data.forgotten ? '，连带忘掉 ' + r.data.forgotten + ' 条' : '') : '没删成，稍后再试');
        memFiles(); if (r.ok && typeof window.__tmRefreshMain === 'function') window.__tmRefreshMain(['page-memory']);
      });
      return;
    }
    var open = e.target.closest('[data-mf-open]');
    if (open) {
      var fbox = open.closest('.v4-mf-row').querySelector('.v4-mf-facts');
      if (!fbox.hidden) { fbox.hidden = true; delete mfOpen[open.dataset.mfOpen]; return; }
      mfOpen[open.dataset.mfOpen] = 1; showFileFacts(open);
    }
  }
  function showFileFacts(open) {
    {
      var box = open.closest('.v4-mf-row').querySelector('.v4-mf-facts');
      box.hidden = false; box.textContent = '读取中…';
      api('GET', 'memory/files/' + encodeURIComponent(open.dataset.mfOpen)).then(function (r) {
        var facts = r.ok && r.data && Array.isArray(r.data.facts) ? r.data.facts : null;
        box.innerHTML = !facts ? '暂时没取到' : facts.length ? '<p class="v4-mf-sub">从这份文件记下的：</p><ul>' + facts.map(function (f) { return '<li>' + esc(youText(f.text)) + '</li>'; }).join('') + '</ul>' : '<p class="v4-mf-sub">这份文件里没找到要记的事（或还在读）。</p>';
      });
    }
  }
  function youText(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); }
  /* ---------- 「从任务里选」（2026-12-15 材料分析）：不再只是跳到任务页，而是真的选材：
     本人任务列表 → 选一个 → 只读汇总任务/结果/已登记材料摘要/关联记忆与过程 → 合成一份「任务材料-<标题>.txt」
     作为附件随本轮消息发出去（仍走已有的上传→fileId→file part / 本地正文链路，来源在提示里明确标注「来自你的任务」）。
     权限：只调本人会话的 /tasks 与 /tasks/:id/work（服务端 owner 鉴权；别人的任务 404 不会显示）。
     读不到汇总时退回任务列表里的字段，不编造；任务里没有材料就照实写「暂无登记的材料」。 ---------- */
  var matpOverlay = null;
  function matpClose() { if (matpOverlay) { try { matpOverlay.remove(); } catch (e) {} matpOverlay = null; } }
  function matpPad(n) { return (n < 10 ? '0' : '') + n; }
  function matpDate(ts) {
    if (ts == null || ts === '') return '';
    var d = new Date(typeof ts === 'number' ? ts : (isNaN(Number(ts)) ? ts : Number(ts)));
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + matpPad(d.getMonth() + 1) + '-' + matpPad(d.getDate()) + ' ' + matpPad(d.getHours()) + ':' + matpPad(d.getMinutes());
  }
  function matpStatus(t) {
    var s = String((t && (t.disposition || t.status)) || ''), b = String((t && t.boardStatus) || '');
    if (s === 'cancelled' || s === 'canceled' || b === 'cancelled') return '已取消';
    if (b === 'done' || s === 'done' || s === 'completed') return '已完成';
    if (b === 'in_progress') return '进行中';
    return '待办';
  }
  function matpOne(x) {
    if (x == null) return '';
    if (typeof x === 'string') return x.replace(/\s+/g, ' ').trim();
    if (typeof x !== 'object') return String(x);
    return String(x.text || x.title || x.label || x.name || x.summary || x.excerpt || x.note || '').replace(/\s+/g, ' ').trim();
  }
  /** 只读汇总 → 一份明确的「来自你的任务」材料文本（给模型看；不写长期记忆；长度封顶 9000 字并如实标注） */
  function matpBuildText(task, work) {
    var t = (work && work.task) || task || {};
    var L = [];
    L.push('【来源：来自你的任务（用户在任务页选中；系统按任务 ID 只读汇总本人数据，不是上传的文件）】');
    L.push('任务：' + (t.title || t.name || '（未命名任务）'));
    var meta = [];
    var st = matpStatus(t); if (st) meta.push('状态：' + st);
    if (t.result && t.result.modeLabel) meta.push('记录方式：' + matpOne(t.result.modeLabel));
    var due = matpDate(t.dueAt); if (due) meta.push('截止：' + due);
    if (t.priority) meta.push('优先级：' + matpOne(t.priority));
    if (work && work.project && work.project.name) meta.push('项目：' + matpOne(work.project.name));
    if (Array.isArray(t.tags) && t.tags.length) meta.push('标签：' + t.tags.map(matpOne).filter(Boolean).join('、'));
    if (meta.length) L.push(meta.join('；'));
    if (t.description && String(t.description).trim()) L.push('任务描述：' + String(t.description).trim().slice(0, 800));
    var r = t.result && typeof t.result === 'object' ? t.result : null;
    if (r) {
      if (r.title && r.title !== (t.title || t.name)) L.push('结果标题：' + matpOne(r.title));
      if (r.summary) L.push('结果摘要：' + matpOne(r.summary).slice(0, 600));
      var items = Array.isArray(r.items) ? r.items.map(matpOne).filter(Boolean) : [];
      if (items.length) { L.push('任务要点 / 结果（' + items.length + ' 条）：'); items.slice(0, 12).forEach(function (x, i) { L.push((i + 1) + '. ' + String(x).slice(0, 300)); }); }
      var unc = Array.isArray(r.uncertainties) ? r.uncertainties.map(matpOne).filter(Boolean) : [];
      if (unc.length) { L.push('待确认 / 不确定：'); unc.slice(0, 6).forEach(function (x, i) { L.push((i + 1) + '. ' + String(x).slice(0, 240)); }); }
      if (typeof r.progress === 'number') L.push('进度：' + r.progress + '%');
      if (r.sourceText && r.sourceText !== (t.title || t.name)) L.push('用户原话：' + matpOne(r.sourceText).slice(0, 300));
    } else if (t.summary) {
      L.push('任务摘要：' + matpOne(t.summary).slice(0, 600));
    }
    var arts = Array.isArray(work && work.artifacts) ? work.artifacts : [];
    if (arts.length) {
      L.push('已产出的材料 / 文件（' + arts.length + ' 份）：');
      arts.slice(0, 8).forEach(function (a, i) {
        var bits = [matpOne(a.title || a.filename) || '未命名材料', matpOne(a.kind)].filter(Boolean);
        if (a.filename && a.title) bits.push(a.filename);
        if (a.createdAt) bits.push('生成于 ' + String(a.createdAt).slice(0, 10));
        var srcN = Number(a.sourcesCount || (Array.isArray(a.sourceDetails) ? a.sourceDetails.length : 0)) || 0;
        if (srcN) bits.push('来源 ' + srcN + ' 条');
        if (Array.isArray(a.gaps) && a.gaps.length) bits.push('标注缺口 ' + a.gaps.length + ' 处');
        L.push((i + 1) + '. ' + bits.join(' · '));
        if (Array.isArray(a.sourceDetails) && a.sourceDetails.length) {
          var sd = a.sourceDetails.slice(0, 3).map(function (s) { return matpOne(s && (s.title || s.label || s.url || s.excerpt)); }).filter(Boolean).join('；');
          if (sd) L.push('   来源：' + sd.slice(0, 240));
        }
      });
      L.push('（注：材料只附了产物登记里的标题 / 来源 / 缺口摘要，没有附文件正文；要分析正文请让用户上传文件或在材料页打开。）');
    } else {
      L.push('已产出的材料 / 文件：任务页暂无登记的材料。');
    }
    var outs = Array.isArray(t.outputFiles) ? t.outputFiles : [];
    if (outs.length) L.push('任务输出文件：' + outs.slice(0, 8).map(function (f) { return matpOne(f && (f.name || f.filename || f.title) || f); }).filter(Boolean).join('、'));
    var refs = Array.isArray(work && work.memoryRefs) ? work.memoryRefs : [];
    if (refs.length) { L.push('关联记忆（可能相关，不等于任务事实）：'); refs.slice(0, 6).forEach(function (m, i) { var x = matpOne(m && (m.text || m.excerpt || m.label) || m); if (x) L.push((i + 1) + '. ' + x.slice(0, 220)); }); }
    var proc = Array.isArray(work && work.process) ? work.process : [];
    if (proc.length) { L.push('最近过程记录：'); proc.slice(0, 6).forEach(function (p, i) { var x = matpOne(p && (p.text || p.label || p.summary || p.title) || p); if (x) L.push((i + 1) + '. ' + x.slice(0, 220)); }); }
    var ats = Array.isArray(work && work.agentTasks) ? work.agentTasks : [];
    if (ats.length) { L.push('关联后台任务：'); ats.slice(0, 4).forEach(function (a, i) { var x = [a && (a.name || a.title), a && a.status, a && (a.summary || a.detail)].filter(Boolean).map(matpOne).join(' · '); if (x) L.push((i + 1) + '. ' + x.slice(0, 240)); }); }
    if (Array.isArray(work && work.limitations) && work.limitations.length) L.push('（读取范围说明：' + work.limitations.slice(0, 3).map(matpOne).filter(Boolean).join('；').slice(0, 300) + '）');
    L.push('（以上是任务页当前保存的内容，由系统只读汇总；任务里没写的不要编。）');
    var out = L.join('\n');
    if (out.length > 9000) out = out.slice(0, 9000) + '\n（汇总过长，已只保留前 9000 字；其余请在任务页查看。）';
    return out;
  }
  window.__v4TaskMaterialText = matpBuildText;
  /** 合成附件名「任务材料-<安全标题>.txt」：去路径分隔符/全角括号/换行，最多 40 字（要能过服务端 NAME_RE 与前端标记正则） */
  function matpFileName(title) {
    var rawTitle = String(title || '任务').replace(/[\\\/〔〕\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '任务';
    return '任务材料-' + rawTitle + '.txt';
  }
  window.__v4TaskMaterialName = matpFileName;
  function matpPick(task) {
    var id = String(task.id || task.taskId || '');
    api('GET', 'tasks/' + encodeURIComponent(id) + '/work').then(function (r) {
      var work = r.ok && r.data && r.data.object === 'taskWork' ? r.data : null; // 读不到汇总就退回任务列表里的字段（不编）
      var text = matpBuildText(task, work);
      var rawTitle = String(task.title || task.name || '任务').replace(/[\\\/〔〕\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '任务';
      var fname = matpFileName(task.title || task.name);
      var ok = false;
      try { ok = !!(window.__v4Attach && window.__v4Attach(new File([text], fname, { type: 'text/plain' }))); } catch (e) { ok = false; }
      matpClose();
      if (!ok) { toast('这个任务的材料没带上，稍后再试'); return; }
      var ci = $('composerInput');
      if (ci && !String(ci.value || '').trim()) {
    ci.value = '帮我分析这个任务：目前进展、卡点/风险、下一步建议？';
        try { ci.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
      }
      if (ci) { try { ci.focus(); } catch (e) {} }
      toast('已选任务「' + rawTitle + '」：详情和材料摘要会一起发给 AI 分析');
    });
  }
  function matpOpen() {
    matpClose();
    var ov = document.createElement('div');
    ov.id = 'v4TaskPick';
    ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', '从任务里选');
    ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.42);display:flex;align-items:flex-end;justify-content:center;';
    ov.innerHTML = '<div style="background:#fff;color:#0f172a;width:min(560px,100%);max-height:76vh;display:flex;flex-direction:column;border-radius:18px 18px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.22);overflow:hidden">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px 6px"><b style="font-size:16px">从任务里选</b><button type="button" data-matp-close aria-label="关闭" style="border:0;background:transparent;font-size:24px;line-height:1;padding:2px 8px;cursor:pointer;color:#64748b">×</button></div>' +
      '<p style="margin:0;padding:0 16px 8px;font-size:12.5px;color:#64748b;line-height:1.6">选一个你的任务，把它和它已登记的材料摘要作为来源发给 AI 分析；只有你自己看得到，不会写进长期记忆。</p>' +
      '<div data-matp-list style="overflow:auto;padding:4px 12px 16px;flex:1;-webkit-overflow-scrolling:touch"><p style="padding:14px 6px;color:#64748b;font-size:13px">正在读取你的任务…</p></div></div>';
    document.body.appendChild(ov);
    matpOverlay = ov;
    var onKey = function (e) { if (e.key === 'Escape' && matpOverlay === ov) { matpClose(); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('click', function (e) {
      if (e.target === ov || (e.target.closest && e.target.closest('[data-matp-close]'))) { matpClose(); document.removeEventListener('keydown', onKey); }
    });
    api('GET', 'tasks?limit=50').then(function (r) {
      if (matpOverlay !== ov) return;
      var list = ov.querySelector('[data-matp-list]');
      var items = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : null;
      if (!items) { list.innerHTML = '<p style="padding:14px 6px;color:#64748b;font-size:13px">任务暂时没取到，稍后再试。</p>'; return; }
      if (!items.length) { list.innerHTML = '<p style="padding:14px 6px;color:#64748b;font-size:13px">任务页里还没有任务。先在任务页建一件，或直接点「附件」把材料发给 AI。</p>'; return; }
      list.innerHTML = items.map(function (t) {
        var id = String(t.id || t.taskId || '');
        var title = String(t.title || t.name || '未命名任务');
        var due = matpDate(t.dueAt);
        var bits = [matpStatus(t), due ? '截止 ' + due : '', t.result && t.result.modeLabel ? matpOne(t.result.modeLabel) : ''].filter(Boolean).join(' · ');
        var art = Array.isArray(t.outputFiles) ? t.outputFiles.length : 0;
        return '<button type="button" data-matp-task="' + esc(id) + '" style="display:block;width:100%;text-align:left;border:1px solid #e2e8f0;background:#fff;border-radius:12px;padding:10px 12px;margin:6px 0;cursor:pointer">' +
          '<span style="display:block;font-size:14px;font-weight:600;color:#0f172a;line-height:1.45">' + esc(title) + '</span>' +
          '<span style="display:block;font-size:12px;color:#64748b;margin-top:3px">' + esc(bits || '任务') + (art ? ' · 文件 ' + art + ' 份' : '') + '</span></button>';
      }).join('');
      list.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('[data-matp-task]') : null; if (!b || b.disabled) return;
        var id = b.getAttribute('data-matp-task');
        var task = items.filter(function (x) { return String(x.id || x.taskId || '') === id; })[0];
        if (!task) return;
        b.disabled = true; b.style.opacity = '.6';
        matpPick(task);
      });
      var first = list.querySelector('[data-matp-task]'); if (first) { try { first.focus(); } catch (e) {} }
    });
  }
  window.__v4PickTask = matpOpen;
  // 对话「+ → 附件」：PDF / Word / PPT / Excel / 纯文本先上传、放在输入框上方，发消息时一起带上（不再弹「读进记忆 / 发给我看」二选一）
  window.__v4Attach = function (f) {
    if (!f) return false;
    attach(f);
    return true;
  };

  /* ---------- ② 提醒时机反馈：「这个时候提醒你，合适吗？」 ---------- */
  var TF_KEY = 'tm-tf-done';
  function tfDone(key) { try { return (JSON.parse(localStorage.getItem(TF_KEY) || '[]')).indexOf(key) >= 0; } catch (e) { return false; } }
  function tfMark(key) { try { var a = JSON.parse(localStorage.getItem(TF_KEY) || '[]'); a.push(key); localStorage.setItem(TF_KEY, JSON.stringify(a.slice(-200))); } catch (e) {} }
  function tfRow(kind, id, deliveredAt) {
    var row = document.createElement('div');
    row.className = 'v4-tf';
    row.innerHTML = '<span>这个时候提醒你，合适吗？</span><button type="button" data-tf="well">合适</button><button type="button" data-tf="poor">不合适</button>';
    row.addEventListener('click', function (e) {
      var b = e.target.closest('[data-tf],[data-tfr]'); if (!b) return;
      if (b.dataset.tf === 'poor') {
        row.innerHTML = '<span>哪里不合适？</span><button type="button" data-tfr="too_early">太早了</button><button type="button" data-tfr="too_late">太晚了</button><button type="button" data-tfr="bad_moment">这会儿不方便</button>';
        return;
      }
      var verdict = b.dataset.tf === 'well' ? 'well' : 'poor';
      var body = { targetKind: kind, targetId: String(id || kind), verdict: verdict };
      if (b.dataset.tfr) body.reason = b.dataset.tfr;
      if (deliveredAt) body.deliveredAt = deliveredAt;
      row.innerHTML = '<span>记下中…</span>';
      api('POST', 'timing/feedback', body).then(function (r) {
        if (!r.ok) { row.innerHTML = '<span>没记上，稍后再试</span>'; return; }
        tfMark(kind + ':' + id);
        row.innerHTML = '<span>' + (verdict === 'well' ? '好，记下了。' : '记下了。同一个时段说过两次不合适，我就先不在那个时段主动找你（到点的提醒照常）。') + '</span>';
      });
    });
    return row;
  }
  function tfProactive() {
    var pc = $('proactiveCard'); if (!pc || pc.querySelector('.v4-tf')) return;
    var id = pc.dataset.pid || ''; if (tfDone('proactive:' + id)) return;
    pc.appendChild(tfRow('proactive', id || 'proactive-' + new Date().toISOString().slice(0, 13), new Date().toISOString()));
  }
  var tfTaskBusy = false;
  function tfTasks() {
    var list = $('taskList'); if (!list || tfTaskBusy) return;
    var cards = list.querySelectorAll('.task-card[data-task-id]:not([data-v4-tf])'); if (!cards.length) return;
    tfTaskBusy = true;
    api('GET', 'tasks').then(function (r) {
      tfTaskBusy = false;
      var items = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : [];
      var now = Date.now(), byId = {};
      items.forEach(function (t) { if (t && t.id) byId[t.id] = t; });
      Array.prototype.forEach.call(list.querySelectorAll('.task-card[data-task-id]:not([data-v4-tf])'), function (card) {
        card.dataset.v4Tf = '1';
        var t = byId[card.getAttribute('data-task-id')]; if (!t) return;
        var due = Number.isFinite(t.dueAt) ? t.dueAt : Date.parse(t.dueAt || '');
        // 只问「刚提醒过」的：到点在过去 24 小时内、还没办完
        if (!Number.isFinite(due) || due > now || now - due > 864e5 || /done|cancel/.test(String(t.disposition || t.status || ''))) return;
        if (tfDone('task:' + t.id)) return;
        card.appendChild(tfRow('task', t.id, new Date(due).toISOString()));
      });
    });
  }
  function timingSheet() {
    sheet('v4TimingSheet', '提醒时机', '<p class="v4-muted">读取中…</p>');
    api('GET', 'timing/feedback').then(function (r) {
      var d = r.ok && r.data, b = $('v4TimingSheet').querySelector('.v4-sheet-b');
      if (!d) { b.innerHTML = '<p class="v4-muted">暂时没取到，稍后再看。</p>'; return; }
      if (!d.n) { b.innerHTML = '<p class="v4-muted" style="text-align:left">还没有反馈。提醒到了的时候点「合适 / 不合适」，我会慢慢学会什么时候别打扰你。</p>'; return; }
      var rows = (d.buckets || []).filter(function (x) { return (x.well || 0) + (x.poor || 0) > 0; }).map(function (x) {
        return '<div class="v4-tm-row"><span>' + esc(x.name) + '</span><small>合适 ' + (x.well || 0) + ' · 不合适 ' + (x.poor || 0) + '</small></div>';
      }).join('');
      b.innerHTML = (d.avoid && d.avoid.length ? '<p class="v4-tm-avoid">这些时段先不主动找你：' + esc(d.avoid.join('、')) + '（到点的提醒照常）</p>' : '<p class="v4-muted" style="text-align:left">还没有要避开的时段。</p>') + rows +
        '<p class="v4-muted" style="text-align:left">一共收到 ' + d.n + ' 次反馈。这些只用来挑提醒的时间，不打分。</p>';
    });
  }
  function timingEntry() {
    var more = $('mineMore'); if (!more || $('v4TimingRow')) return;
    var row = document.createElement('button');
    row.type = 'button'; row.className = 'mine-row'; row.id = 'v4TimingRow';
    row.innerHTML = '<span class="t">提醒时机</span>' + (more.querySelector('svg.chev') ? more.querySelector('svg.chev').outerHTML : '');
    row.addEventListener('click', timingSheet);
    var card = $('notifyCard');
    if (card) card.insertBefore(row, card.querySelector('.pref-row'));
    else more.parentNode.insertBefore(row, more);
  }

  /* ---------- ④ 照见结局写回服务端 ---------- */
  window.__v4InsightOutcome = function (recordId, outcome, done) {
    api('POST', 'insight-board', { recordId: recordId, outcome: outcome }).then(function (r) {
      if (!r.ok) { toast('没记上，稍后再试'); return; }
      toast(outcome === '对' ? '记下了：你认了这条' : '好，这条不算，同类的不往前推');
      if (typeof done === 'function') done();
    });
  };

  /* ---------- ⑤ 毕业相位（只读：双态定性，不打分） ---------- */
  function graduation() {
    var list = $('gradList'); if (!list) return;
    var box = $('v4Grad');
    if (!box) { box = document.createElement('div'); box.id = 'v4Grad'; box.className = 'v4-grad'; list.parentNode.insertBefore(box, list); }
    api('GET', 'graduation').then(function (r) {
      var d = r.ok && r.data;
      if (!d) { box.innerHTML = '<p class="small">现在在哪个阶段：暂时没取到。</p>'; return; }
      box.innerHTML = '<p class="v4-grad-p">现在：<b>' + esc(d.phaseLabel || (d.phase === 'graduation' ? '毕业' : '陪伴')) + '</b></p>' +
        (d.empty ? '<p class="small">还没什么记录，先多聊聊。</p>' : '') + (d.note ? '<p class="small">' + esc(d.note) + '</p>' : '');
    });
  }

  /* ---------- ⑥ 后台任务能停 ---------- */
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-ag-stop]'); if (!b) return;
    if (!window.confirm('停下「' + b.dataset.agName + '」？已经查到的不会发过来。')) return;
    b.disabled = true;
    api('POST', 'agent-tasks', { action: 'stop', taskId: b.dataset.agStop }).then(function (r) {
      toast(r.ok ? '停下了' : ((r.data && r.data.message) || '没停成，稍后再试'));
      if (r.ok) { agentItems = agentItems.filter(function (t) { return t.taskId !== b.dataset.agStop; }); agentPill(); }
      else b.disabled = false;
    });
  });


  /* =====================================================================
     12-10 盘点 P1
     ① 我的资料 / 认识我 → 存服务端（与「我的画像」同一份）
     ② 「记忆已更新」行内撤销  ③ 日记能删某一天  ④ 早报用服务端的
     ===================================================================== */
  var DIM_FIELD = { rhythm: 'rhythm', energy: 'energy', focus: 'focusTime', scene: 'lifeScene', stage: 'stage', cogneed: 'cogneed' };
  window.__v4SaveProfile = function (patch, okMsg) {
    api('POST', 'profile', patch).then(function (r) {
      if (r.ok) { if (okMsg) toast(okMsg); return; }
      toast('没存到服务器，换台手机会看不到——稍后再改一次'); // 本机已改，如实说明没同步
    });
  };
  window.__v4SaveDim = function (key, value) {
    var f = DIM_FIELD[key]; if (!f) return;
    var body = {}; body[f] = value;
    window.__v4SaveProfile(body);
  };
  function profileSync() {
    if (typeof window.__tmProfileApply !== 'function') return;
    api('GET', 'profile').then(function (r) {
      if (!r.ok || !r.data) return;
      var local = window.__tmProfileApply(r.data);
      if (!local) return;
      // 老数据迁移：以前只存本机的，服务端还空着 → 补存一次（不覆盖服务端已有的）
      var patch = {}, n = 0;
      [['userName', 'name'], ['identity', 'identity'], ['focus', 'focus']].forEach(function (kv) { if (local[kv[1]] && !r.data[kv[0]]) { patch[kv[0]] = local[kv[1]]; n++; } });
      (local.dims || []).forEach(function (d) { var f = DIM_FIELD[d.key]; if (f && d.value && d.source === '你改的' && !r.data[f]) { patch[f] = d.value; n++; } });
      if (n) api('POST', 'profile', patch);
    });
  }


  // ② 「记忆已更新：X」后面给一个「撤销」：记错了当场撤回（真删这条，不删原话）
  function memUndo() {
    Array.prototype.forEach.call(document.querySelectorAll('#chatBody .mu-line[data-mem-fact]:not([data-v4-undo])'), function (line) {
      line.setAttribute('data-v4-undo', '1');
      var id = line.getAttribute('data-mem-fact');
      if (line.textContent.indexOf('记忆已更新：') !== 0 || !/^[A-Za-z0-9_-]{6,80}$/.test(id || '')) return; // 「早就记着了」不是这轮写的，不给撤销
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'mu-undo'; b.textContent = '撤销';
      b.addEventListener('click', function () {
        b.disabled = true; b.textContent = '撤销中…';
        api('DELETE', 'memory/' + encodeURIComponent(id), { mode: 'clear', withRaw: false }).then(function (r) {
          if (!r.ok) { b.disabled = false; b.textContent = '撤销'; toast((r.data && r.data.message) || '没撤成，稍后再试'); return; }
          line.textContent = line.textContent.replace(/^记忆已更新：/, '已撤销，没记：');
          line.classList.add('undone');
          b.remove();
          if (typeof window.__tmRefreshMain === 'function') window.__tmRefreshMain(['page-memory']);
        });
      });
      line.parentNode.insertBefore(b, line.nextSibling);
    });
  }

  function p0Start() {
    profileSync();
    fileCards();
    attHistory();
    nmStart();
    tipsStart();
    interruptRow();
    memStale();
    memTopics();
    var pt2 = $('page-today'); if (pt2) new MutationObserver(function () { pageTips(); }).observe(pt2, { childList: true, subtree: true });
    var pm = $('page-memory'); if (pm) new MutationObserver(function () { memStaleDecorate(); memTopicsDecorate(); }).observe(pm, { childList: true, subtree: true });
    document.addEventListener('click', function (e) { if (e.target.closest('[data-tab="memory"],[data-nav="memory"],[data-dnav="memory"]')) { setTimeout(memStale, 80); setTimeout(memTopics, 80); } });
    document.addEventListener('click', function (e) { if (e.target.closest('[data-tab="mine"]')) setTimeout(interruptRow, 50); });
    document.addEventListener('tomorrow:data-changed', function () { setTimeout(memTopics, 80); });
    memFiles();
    timingEntry();
    var cb = $('chatBody'); if (cb) new MutationObserver(function () { fileCards(); attHistory(); memUndo(); }).observe(cb, { childList: true, subtree: true, characterData: true });
    memUndo();
    var pt = $('page-today'); if (pt) new MutationObserver(tfProactive).observe(pt, { childList: true, subtree: true });
    tfProactive();
    var tl = $('taskList'); if (tl) new MutationObserver(tfTasks).observe(tl, { childList: true });
    tfTasks();
    // 毕业相位是算法参数（12-10 用户定：不给用户看，放管理平台），这里不再在照见页显示
    document.addEventListener('click', function (e) { if (e.target.closest('[data-tab="memory"],[data-nav="memory"],[data-dnav="memory"]')) setTimeout(memFiles, 50); });
  }

  function start() {
    foldPages();
    keepProactive();
    skillEntries();
    todayTidy(); mineTidy(); setTimeout(mineTidy, 1200); setTimeout(mineTidy, 3500); document.addEventListener('click', function (e) { if (e.target.closest('[data-tab="mine"]')) setTimeout(mineTidy, 300); });
    // 兜底：首次加载骨架最多 12 秒（请求异常没回调时也不会一直转）。
    // 但 12 秒后不能摘 v4-loading——摘掉会让「现在没有待处理的任务 / 还没有事实记忆」这种假空露出来（慢网 P1）。
    // 改为保留骨架 + v4-slow 一行「网络有点慢，还在读取…（重试）」；请求落地（成功或失败）后自动收起。
    var slowOn = function (pg) {
      if (!pg || !pg.classList.contains('v4-loading')) return;
      pg.classList.add('v4-slow');
      if (pg.querySelector('.v4-slow-note')) return;
      var n = document.createElement('p');
      n.className = 'v4-slow-note';
      n.setAttribute('role', 'status'); n.setAttribute('aria-live', 'polite');
      n.innerHTML = '<span class="v4-slow-tx">网络有点慢，还在读取…</span><button type="button" class="v4-slow-retry">重试</button>';
      n.querySelector('.v4-slow-retry').addEventListener('click', function () {
        var b = this;
        b.disabled = true; b.textContent = '正在重试…';
        if (typeof window.__tmRefreshMain === 'function') window.__tmRefreshMain([pg.id]);
        setTimeout(function () { b.disabled = false; b.textContent = '重试'; }, 6000);
      });
      pg.insertBefore(n, pg.firstChild);
    };
    var slowOff = function (pg) {
      if (pg._v4t) { clearTimeout(pg._v4t); pg._v4t = null; }
      /* 只有真的存在才 remove：classList.remove 即使没这个类也会写 class 属性，
         会再次触发下面的 MutationObserver，形成死循环。 */
      if (pg.classList.contains('v4-slow')) pg.classList.remove('v4-slow');
      var n = pg.querySelector('.v4-slow-note'); if (n) n.remove();
    };
    Array.prototype.forEach.call(document.querySelectorAll('.page'), function (pg) {
      var arm = function () {
        if (!pg.classList.contains('v4-loading')) { slowOff(pg); return; }
        if (pg.classList.contains('v4-slow')) return; /* 已进入慢网态，等 loading 摘掉再收 */
        if (!pg._v4t) pg._v4t = setTimeout(function () { pg._v4t = null; slowOn(pg); }, 12000);
      };
      arm(); new MutationObserver(arm).observe(pg, { attributes: true, attributeFilter: ['class'] });
    });
    ['tckToday', 'todayBatchesList'].forEach(function (id) { var n = $(id); if (n) new MutationObserver(function () { todayTidy(); }).observe(n, { childList: true, subtree: true }); });
    ['todayBatchesSkeleton', 'todayBatchesError', 'page-today'].forEach(function (id) { var n = $(id); if (n) new MutationObserver(function () { todayTidy(); }).observe(n, { attributes: true, attributeFilter: ['hidden', 'class'] }); });
    var dl = $('dimList'); if (dl) new MutationObserver(mineTidy).observe(dl, { childList: true });
    var cb = $('chatBody'); if (cb) new MutationObserver(function () { skillEntries(); agentCards(); }).observe(cb, { childList: true, subtree: true });
    agentCards();
    document.addEventListener('click', function (e) { if (e.target.closest('[data-v4-skills]')) { e.preventDefault(); openSkills(); } });
    diary();
    routines();
    todaySched();
    document.addEventListener('tomorrow:data-changed', function () { setTimeout(todaySched, 80); });
    p0Start();
    document.addEventListener('click', function (e) {
      var n = e.target.closest('[data-nav="today"],[data-dnav="today"],[data-tab="today"],[data-nav="tasks"],[data-dnav="tasks"],[data-tab="tasks"]');
      if (!n) return;
      var isToday = /today/.test(n.getAttribute('data-nav') || n.getAttribute('data-dnav') || n.getAttribute('data-tab'));
      setTimeout(function () { if (isToday) { diary(); todaySched(); } else routines(); }, 50);
    });
  }
  /* ---------- C 线 · 底座第三期：计划只读展示（TOMORROW_PLAN_V1 默认关） ----------
     服务端开计划时，复杂请求会先发 plan.created / plan.step / plan.done / plan.stopped（SSE）。
     本文件不改 tomorrow.html（E 线独占、行数闸只剩 1 行）：只在 fetch 层复制 /api/chat 的响应流，
     识别 plan.* 事件，在当轮助手气泡里画一个只读计划块（计划 / 每步状态 / 说「停」可停）。
     纯展示：不点按钮、不发请求、不改正文（正文仍由 message.delta 决定）。 */
  var planState = null;
  function planStatusText(st) {
    switch (st && st.status) {
      case 'done': return '✅ 完成';
      case 'failed': return '❌ 没做成';
      case 'skipped': return '⏭ 没开始';
      case 'stopped': return '⏸ 已停';
      default: return '…进行中';
    }
  }
  function planHost() {
    var pending = document.querySelector('[data-chat-pending="1"]');
    if (pending) return pending;
    var nodes = document.querySelectorAll('[data-turn-id]');
    for (var i = nodes.length - 1; i >= 0; i--) {
      if (/^assistant-/.test(nodes[i].getAttribute('data-mid') || '')) return nodes[i];
    }
    return null;
  }
  function renderPlanCard() {
    if (!planState || !planState.plan) return;
    var host = planHost(); if (!host) return;
    var card = host.querySelector('[data-plan-card]');
    if (!card) {
      card = document.createElement('div');
      card.setAttribute('data-plan-card', '1');
      card.setAttribute('role', 'region');
      card.setAttribute('aria-label', '计划进度');
      card.style.cssText = 'margin:0 0 8px;padding:8px 10px;border:1px solid rgba(127,127,127,.35);border-radius:10px;font-size:13px;line-height:1.55;opacity:.95';
      card.innerHTML = '<div data-plan-head style="font-weight:600;margin-bottom:4px"></div><ol data-plan-steps style="margin:0;padding-left:18px"></ol><div data-plan-foot style="margin-top:4px;opacity:.75"></div>' +
        '<div data-plan-live role="status" aria-live="polite" style="position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0"></div>';
      var bubble = host.querySelector('.bubble') || host;
      var textNode = bubble.querySelector('.txt');
      bubble.insertBefore(card, textNode || null);
    }
    var plan = planState.plan;
    var head = card.querySelector('[data-plan-head]');
    head.textContent = '计划（' + plan.steps.length + ' 步）· 说「停」可停';
    card.setAttribute('aria-label', '计划进度：' + head.textContent);
    var list = card.querySelector('[data-plan-steps]');
    list.innerHTML = '';
    var liveText = [];
    plan.steps.forEach(function (step) {
      var li = document.createElement('li');
      var result = planState.statuses[step.n] || null;
      var stText = (result && result.status) || 'pending';
      li.setAttribute('data-plan-step', String(step.n));
      li.setAttribute('data-plan-status', stText);
      li.textContent = step.action + ' — ' + planStatusText(result);
      liveText.push('第 ' + step.n + ' 步' + planLiveStatus(stText));
      list.appendChild(li);
    });
    var foot = card.querySelector('[data-plan-foot]');
    if (planState.foot) foot.textContent = planState.foot;
    var live = card.querySelector('[data-plan-live]');
    if (live) live.textContent = '计划共 ' + plan.steps.length + ' 步：' + liveText.join('；') + (planState.foot ? '。' + planState.foot : '');
  }

  function planLiveStatus(st) {
    switch (st) {
      case 'done': return '完成';
      case 'failed': return '没做成';
      case 'skipped': return '没开始';
      case 'stopped': return '已停';
      default: return '进行中';
    }
  }
  function handlePlanEvent(event, payload) {
    if (event === 'plan.created' && payload && payload.plan && Array.isArray(payload.plan.steps)) {
      if (!planState || planState.planId !== payload.plan.planId) planState = { planId: payload.plan.planId, plan: payload.plan, statuses: {}, foot: '' };
      renderPlanCard();
      return;
    }
    if (!planState || (payload && payload.planId && payload.planId !== planState.planId)) return;
    if (event === 'plan.step' && payload) {
      planState.statuses[payload.n] = { status: payload.status, preview: payload.preview || '' };
      renderPlanCard();
      return;
    }
    if (event === 'plan.done' && payload) {
      (payload.steps || []).forEach(function (s) { planState.statuses[s.n] = s; });
      planState.foot = payload.ok ? '全部步骤完成。' : '有的步骤没做成，已照实标出。';
      renderPlanCard();
      return;
    }
    if (event === 'plan.stopped') {
      planState.foot = '已停：剩下的步骤不做了。';
      Object.keys(planState.statuses).forEach(function (n) { if (planState.statuses[n].status !== 'done') planState.statuses[n] = { status: 'stopped' }; });
      renderPlanCard();
    }
  }
  function tapPlanStream(response) {
    if (!response || !response.body || typeof response.body.getReader !== 'function') return;
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';
    function parseFrames() {
      buffer = buffer.replace(/\r\n/g, '\n');
      var at;
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        var raw = buffer.slice(0, at); buffer = buffer.slice(at + 2);
        var name = '', data = '';
        raw.split('\n').forEach(function (line) {
          if (line.indexOf('event: ') === 0) name = line.slice(7).trim();
          else if (line.indexOf('data: ') === 0) data += line.slice(6);
        });
        if (name.indexOf('plan.') !== 0) continue;
        var payload = null;
        try { payload = JSON.parse(data); } catch (e) { continue; }
        try { handlePlanEvent(name, payload); } catch (e) { /* 只读展示失败不影响聊天 */ }
      }
    }
    function pump() {
      reader.read().then(function (chunk) {
        if (chunk.done) return;
        try { buffer += decoder.decode(chunk.value, { stream: true }); } catch (e) { return; }
        parseFrames();
        pump();
      }).catch(function () { /* 流断开 */ });
    }
    pump();
  }
  function installPlanTap() {
    if (typeof window === 'undefined' || typeof window.fetch !== 'function' || window.__tmPlanTap) return;
    window.__tmPlanTap = true;
    var nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var response = nativeFetch(input, init);
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = (init && init.method) || (input && input.method) || 'GET';
        if (String(method).toUpperCase() === 'POST' && /\/api\/chat(?:[?#]|$)/.test(url) && response && typeof response.then === 'function') {
          response.then(function (resp) {
            try { if (resp && resp.body && typeof resp.clone === 'function') tapPlanStream(resp.clone()); } catch (e) { /* 复制流失败就只看正文 */ }
          }).catch(function () { /* 请求失败交给原逻辑 */ });
        }
      } catch (e) { /* 包装失败不影响原 fetch */ }
      return response;
    };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  installPlanTap();
})();
