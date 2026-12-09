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
    if (!tokenP) tokenP = fetch(base() + '/api/tomorrow/session', { method: 'POST', cache: 'no-store' })
      .then(function (r) { return r && r.ok ? r.json() : null; }).then(function (j) { return j && j.token || null; }).catch(function () { return null; });
    return tokenP;
  }
  function api(method, path, body) {
    var b = base();
    if (b === null) return Promise.resolve({ ok: false, data: null });
    return token().then(function (t) {
      var h = { 'X-Requested-With': 'fetch' };
      if (t) h['x-p5-session'] = t;
      if (body !== undefined) h['content-type'] = 'application/json';
      return fetch(b + '/api/tomorrow/' + path, { method: method, headers: h, credentials: 'same-origin', cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
    }).then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { return { ok: r.ok, data: d }; }); })
      .catch(function () { return { ok: false, data: null }; });
  }
  function toast(msg) {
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
  var TODAY_KEEP = ['relationLine', 'tckToday', 'todayBatches', 'askHost', 'v4Diary'];
  function foldPages() {
    fold('page-today', 'todayMore', '更多：快捷入口、此刻情境、判断与回顾', function (el) {
      return TODAY_KEEP.indexOf(el.id) >= 0 || el.classList.contains('page-topbar') || el.classList.contains('hero');
    });
    var mem = $('page-memory');
    if (mem && !$('memMore')) {
      var moving = ['memSourceTabs', 'factForm'].map($).filter(Boolean);
      var strip = mem.querySelector(':scope > .strip'); if (strip) moving.unshift(strip);
      var pref = mem.querySelector('.pref-row'); pref = pref && pref.closest('.card'); if (pref) moving.push(pref);
      if (moving.length) {
        var d = document.createElement('details');
        d.className = 'v4-more'; d.id = 'memMore';
        d.innerHTML = '<summary>更多：自己加一条、按来源看、记忆偏好</summary><div class="v4-more-body"></div>';
        moving.forEach(function (el) { d.lastChild.appendChild(el); });
        mem.appendChild(d);
      }
    }
  }

  /* ---------- 2) 首次引导：沿用现有三步引导（可「先逛逛」）+ 对话页问候与示例句，不再另加卡（交叉验证：重复）。
     「我注意到」主动卡属于第一层：被折叠进「更多」时搬回卡片下方。 */
  function keepProactive() {
    var more = $('todayMore'); if (!more) return;
    var lift = function () {
      var pc = $('proactiveCard'), anchor = $('todayBatches');
      if (pc && more.contains(pc) && anchor) anchor.parentNode.insertBefore(pc, anchor);
    };
    lift();
    new MutationObserver(lift).observe(more, { childList: true, subtree: true });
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
  var diaryRetry = 0;
  function diary() {
    var host = $('page-today'); if (!host) return;
    var box = $('v4Diary');
    if (!box) {
      box = document.createElement('section');
      box.id = 'v4Diary'; box.className = 'v4-diary'; box.setAttribute('aria-label', '今天的记录');
      var more = $('todayMore');
      host.insertBefore(box, more || null);
    }
    api('GET', 'diaries?limit=7').then(function (r) {
      var items = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : [];
      var fresh = items.filter(function (d) { return d.state === 'fresh' && d.text; }).slice(0, 3);
      var html = '<h2 class="sec-title">每天的记录</h2>';
      if (!fresh.length) {
        html += '<div class="card v4-diary-empty">' + (items.length && r.data.updating ? '正在整理你今天说过的话…' : '和我聊聊，日子会慢慢被记录下来。') + '</div>';
      } else {
        html += fresh.map(function (d) {
          return '<details class="card v4-diary-item"><summary><span class="v4-d-day">' + esc(dayLabel(d.day)) + '</span><span class="v4-d-title">' + esc(diaryHead(d)) + '</span></summary><p class="v4-d-text">' + esc(d.text) + '</p></details>';
        }).join('');
      }
      box.innerHTML = html;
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
      b.type = 'button'; b.className = 'chip'; b.setAttribute('data-v4-skills', '1'); b.textContent = '我还能做什么';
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

  /* ---------- 4) 定时任务 ---------- */
  var WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  function routines() {
    var view = $('taskListView'), list = $('taskList'); if (!view || !list) return;
    var box = $('v4Routines');
    if (!box) {
      box = document.createElement('section');
      box.id = 'v4Routines'; box.className = 'v4-routines';
      view.insertBefore(box, list);
      box.addEventListener('click', onRoutineClick);
      box.addEventListener('submit', onRoutineSubmit);
      box.addEventListener('toggle', function (e) { if (e.target.open) box.dataset.open = '1'; else delete box.dataset.open; }, true);
    }
    api('GET', 'routines').then(function (r) {
      var items = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : [];
      box.innerHTML = '<details class="card v4-rt"' + (box.dataset.open ? ' open' : '') + '><summary><span class="v4-rt-t">定时任务</span><span class="v4-rt-n">' +
        (items.length ? items.length + ' 个' : '每天 / 每周固定提醒') + '</span></summary>' +
        items.map(function (x) {
          return '<div class="v4-rt-row' + (x.enabled === false ? ' off' : '') + '"><span class="v4-rt-tt">' + esc(x.title) + '<small>' + esc(x.scheduleText || '') + (x.enabled === false ? ' · 已暂停' : '') + '</small></span>' +
            '<button type="button" class="btn btn-ghost" data-rt-toggle="' + esc(x.id) + '" data-on="' + (x.enabled === false ? '0' : '1') + '">' + (x.enabled === false ? '开启' : '暂停') + '</button>' +
            '<button type="button" class="btn btn-ghost" data-rt-del="' + esc(x.id) + '" aria-label="删除">删除</button></div>';
        }).join('') +
        '<form class="v4-rt-form"><input name="title" maxlength="40" placeholder="比如：吃维生素" required>' +
        '<select name="rep"><option value="daily">每天</option><option value="work">工作日</option><option value="weekend">周末</option>' +
        WEEK.map(function (w, i) { return '<option value="w' + i + '">每周' + w + '</option>'; }).join('') + '</select>' +
        '<input name="at" type="time" value="09:00" required><button class="btn btn-primary" type="submit">添加</button></form></details>';
    });
  }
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
    else schedule = { type: 'weekly', at: at, days: [Number(rep.slice(1))] };
    $('v4Routines').dataset.open = '1';
    api('POST', 'routines', { title: f.title.value.trim(), schedule: schedule }).then(function (r) {
      toast(r.ok ? '已添加，到点提醒你' : ((r.data && r.data.message) || '没成功，稍后再试'));
      routines();
    });
  }

  function start() {
    foldPages();
    keepProactive();
    skillEntries();
    var cb = $('chatBody'); if (cb) new MutationObserver(skillEntries).observe(cb, { childList: true });
    document.addEventListener('click', function (e) { if (e.target.closest('[data-v4-skills]')) { e.preventDefault(); openSkills(); } });
    diary();
    routines();
    document.addEventListener('click', function (e) {
      var n = e.target.closest('[data-nav="today"],[data-dnav="today"],[data-tab="today"],[data-nav="tasks"],[data-dnav="tasks"],[data-tab="tasks"]');
      if (!n) return;
      setTimeout(/today/.test(n.getAttribute('data-nav') || n.getAttribute('data-dnav') || n.getAttribute('data-tab')) ? diary : routines, 50);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
