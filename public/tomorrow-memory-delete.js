// 记忆页「删除」+ 聊天消息「删除这条」（cc 2026-12-08，用户拍板：默认保留聊天记录，另给「同时删除聊天里相关的原话」选项）。
// 独立小文件，不往 tomorrow.html 堆代码（行数门）；文本一律 textContent，不拼 HTML。
// 每条远端事实（.mem-item[data-fact-id]）挂一个「删除」按钮 → 行内确认（带勾选框，默认不勾）→
// DELETE /api/tomorrow/memory/:id {mode:'clear', withRaw}。勾了的话，服务端把命中的原话（和紧跟的复述回复）
// 换成占位，这里再把本机缓存的聊天记录同步换掉，免得设备上还留着原文。
(function () {
  function you(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); } // 12-10：记忆是写给他看的，「用户」一律说「你」
  'use strict';
  var REDACTED_TEXT = '（这条已按你的要求删除）';
  function token() {
    if (typeof window !== 'undefined' && typeof window.__tmSessionToken === 'function') return window.__tmSessionToken(); // 12-10：与页面共用一份会话令牌
    return fetch('/api/tomorrow/session', { method: 'POST', cache: 'no-store', headers: { 'X-Requested-With': 'fetch' } })
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { return j && j.token; }).catch(function () { return null; });
  }
  function del(factId, withRaw) {
    return token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }; if (tk) h['x-p5-session'] = tk;
      return fetch('/api/tomorrow/memory/' + encodeURIComponent(factId), { method: 'DELETE', headers: h, body: JSON.stringify({ mode: 'clear', withRaw: !!withRaw }) });
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, data: j }; }, function () { return { ok: r.ok, data: null }; });
    }).catch(function () { return { ok: false, data: null }; });
  }
  // 本机缓存里的聊天记录：命中的用户原话和紧跟的那条回复换成占位
  function scrubLocal(texts) {
    var L = window.TomorrowLocal; if (!L) return;
    var want = (texts || []).map(function (t) { return String(t || '').trim(); }).filter(Boolean);
    if (!want.length) return;
    function scrub(root) {
      var changed = false;
      var ms = root.querySelectorAll('.msg');
      Array.prototype.forEach.call(ms, function (m, i) {
        if (!m.classList.contains('user')) return;
        var b = m.querySelector('.bubble'); if (!b) return;
        var t = (b.textContent || '').trim();
        if (!want.some(function (w) { return t === w || t.indexOf(w) >= 0; })) return;
        b.textContent = REDACTED_TEXT; changed = true;
        var nx = ms[i + 1];
        if (nx && !nx.classList.contains('user')) { var nb = nx.querySelector('.bubble'); if (nb) nb.textContent = REDACTED_TEXT; }
      });
      return changed;
    }
    L.convs().forEach(function (conv) {
      var live = L.live(conv.id);
      if (live) { if (scrub(live)) conv.html = live.innerHTML; return; }
      if (conv.html) { var d = document.createElement('div'); d.innerHTML = conv.html; if (scrub(d)) conv.html = d.innerHTML; }
    });
    L.save();
  }
  function toast(msg) {
    var el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:88px;transform:translateX(-50%);background:rgba(20,20,20,.88);color:#fff;padding:10px 14px;border-radius:10px;font-size:14px;z-index:9999;max-width:86vw';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3200);
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function attach(item) {
    if (item.getAttribute('data-del-ready')) return;
    var row = item.querySelector('.row'); if (!row) return;
    item.setAttribute('data-del-ready', '1');
    var factId = item.getAttribute('data-fact-id');
    var btn = el('button', 'btn btn-quiet', '删除'); btn.type = 'button'; btn.setAttribute('data-del', '');
    row.appendChild(btn);
    var box = el('div', 'ins-ask'); box.hidden = true; box.setAttribute('data-del-confirm', '');
    box.appendChild(el('p', 'q', '删除这条记忆？删除后我不会再用它，也不会再从聊天里把这句话翻出来。'));
    var label = el('label', 'small'); label.style.cssText = 'display:flex;gap:6px;align-items:center;margin:6px 0';
    var cb = document.createElement('input'); cb.type = 'checkbox'; cb.setAttribute('data-del-raw', '');
    label.appendChild(cb); label.appendChild(document.createTextNode('同时删除聊天里相关的原话（默认保留聊天记录）'));
    box.appendChild(label);
    var acts = el('span'); acts.style.cssText = 'display:flex;gap:8px';
    var ok = el('button', 'btn btn-primary', '确定删除'); ok.type = 'button'; ok.style.flex = '1'; ok.setAttribute('data-del-ok', '');
    var cancel = el('button', 'btn btn-ghost', '取消'); cancel.type = 'button';
    acts.appendChild(ok); acts.appendChild(cancel); box.appendChild(acts);
    item.appendChild(box);
    btn.addEventListener('click', function (e) { e.stopPropagation(); box.hidden = false; item.classList.add('open'); item.setAttribute('aria-expanded', 'true'); });
    cancel.addEventListener('click', function (e) { e.stopPropagation(); box.hidden = true; });
    box.addEventListener('click', function (e) { e.stopPropagation(); });
    ok.addEventListener('click', function (e) {
      e.stopPropagation();
      var withRaw = cb.checked; ok.disabled = true;
      del(factId, withRaw).then(function (r) {
        ok.disabled = false;
        if (!r.ok) { toast('没删成：' + ((r.data && r.data.message) || '请稍后再试') + '（什么都没变）'); return; }
        var raw = r.data && r.data.raw;
        if (raw && raw.texts && raw.texts.length) scrubLocal(raw.texts);
        toast(!withRaw ? '已删除这条记忆，聊天记录保留'
          : raw && raw.ok === false ? '记忆已删除，但聊天原话没删成，请再试一次'
            : raw && raw.redacted ? '已删除这条记忆，并删掉了聊天里相关的 ' + raw.texts.length + ' 句原话'
              : '已删除这条记忆（聊天里没找到相关原话）');
        try { document.dispatchEvent(new Event('tomorrow:data-changed')); } catch (_) {}
        if (window.TomorrowLocal) window.TomorrowLocal.refresh(['page-memory']);
      });
    });
  }
  // ---- 记忆页「已过时」：被你后来的说法取代的旧记忆（M1），写明哪天哪句话；可「还是旧的对」撤回 ----
  function api(method, path, body) {
    /* 读路径统一走 TomorrowAPI.get（与分享/主链路共享 d edupe+短缓存）；写路径保持 raw fetch。 */
    if (method === 'GET' && window.TomorrowAPI && typeof TomorrowAPI.get === 'function') {
      return Promise.resolve(TomorrowAPI.get(path)).then(function (d) {
        return d === null || d === undefined ? { ok: false, data: null } : { ok: true, data: d };
      }, function () { return { ok: false, data: null }; });
    }
    return token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch' }; if (tk) h['x-p5-session'] = tk; if (body) h['Content-Type'] = 'application/json';
      return fetch(path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined });
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }, function () { return { ok: r.ok, data: null }; }); })
      .catch(function () { return { ok: false, data: null }; });
  }
  var supBusy = false, supLastAt = 0;
  function day(ms) { var d = new Date(ms); return (d.getMonth() + 1) + '月' + d.getDate() + '日'; }
  function supersededError(list) {
    var box = document.getElementById('supersededBox');
    if (!box) {
      box = el('div'); box.id = 'supersededBox'; box.style.marginTop = '14px';
      if (list.parentNode) list.parentNode.insertBefore(box, list.nextSibling);
    }
    var old = box.querySelector('.mem-load-err');
    if (old) old.remove();
    var note = el('p', 'small mem-load-err', '已过时的记忆暂时读不到，不代表没有。');
    note.setAttribute('role', 'status');
    var btn = el('button', 'btn btn-ghost mem-retry', '再试一次'); btn.type = 'button';
    btn.addEventListener('click', function () { renderSuperseded(true); });
    note.appendChild(document.createTextNode(' '));
    note.appendChild(btn);
    box.appendChild(note);
  }
  function renderSuperseded(force) {
    var list = document.getElementById('factList'); if (!list || supBusy) return;
    /* scan() 每次 DOM 变动都会进来：15 秒内不重复拉，切 tab 回来不无谓请求；
       数据真变了走 tomorrow:data-changed 失效（见 start），重试按钮 force。 */
    if (!force && supLastAt && Date.now() - supLastAt < 15000) return;
    supBusy = true;
    api('GET', '/api/tomorrow/memory/superseded').then(function (r) {
      supBusy = false;
      if (!r.ok || !r.data || !Array.isArray(r.data.items)) {
        /* 失败不整卡消失：已有旧内容保留，只加失败说明 + 重试 */
        supersededError(list);
        return;
      }
      supLastAt = Date.now();
      var box = document.getElementById('supersededBox');
      var items = r.data.items;
      if (!items.length) { if (box) box.remove(); return; }
      if (!box) { box = el('div'); box.id = 'supersededBox'; box.style.marginTop = '14px'; list.parentNode.insertBefore(box, list.nextSibling); }
      box.textContent = '';
      box.appendChild(el('p', 'small', '已过时（你后来说了新的、同一件事合并了、对应的任务做完或取消了、或是让我办的一次性的事；都留着备查，点「还是旧的对」能找回）'));
      items.forEach(function (it) {
        var row = el('div', 'mem-item');
        var t = el('p', 'txt', you(it.text)); t.style.textDecoration = 'line-through'; t.style.opacity = '.6';
        row.appendChild(t);
        // 12-10 复盘：记忆整理合并/清掉的（by.reason 写着原因）不是「你说了新的」，照实显示原因
        // 12-11 任务联动：任务做完/取消带走的计划（reason task_done / task_cancelled）
        var why = it.by && /^task_/.test(it.by.reason || '') && it.by.text ? day(it.supersededAt) + ' ' + it.by.text.slice(0, 60)
          : it.by && it.by.reason && /合并|一次性|不做了/.test(it.by.reason) ? day(it.supersededAt) + ' 整理：' + it.by.reason.slice(0, 60)
          : it.by && it.by.text ? '你' + day(it.by.at || it.supersededAt) + '说「' + it.by.text.slice(0, 60) + '」' : '你' + day(it.supersededAt) + '说了新的情况';
        row.appendChild(el('p', 'src', why));
        var bar = el('div', 'row'); var undo = el('button', 'btn btn-quiet', '还是旧的对'); undo.type = 'button';
        undo.addEventListener('click', function () {
          undo.disabled = true;
          api('POST', '/api/tomorrow/memory/superseded', { factId: it.factId }).then(function (x) {
            undo.disabled = false;
            if (!x.ok) { toast('没改成，请稍后再试'); return; }
            toast('好，「' + you(it.text).slice(0, 20) + '」恢复成现在的情况');
            if (window.TomorrowLocal) window.TomorrowLocal.refresh(['page-memory']);
          });
        });
        bar.appendChild(undo); row.appendChild(bar); box.appendChild(row);
      });
    });
  }
  // ---- 记忆页「我对你的了解」（M3）：模型按当前记忆写的画像，每段有依据；依据被改删时整份不显示、后台重写 ----
  var sumBusy = false, sumRetry = 0, sumLastAt = 0;
  function ago(iso) {
    var m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟前' : m < 1440 ? Math.round(m / 60) + ' 小时前' : Math.round(m / 1440) + ' 天前';
  }
  var CROWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8 4.5 4L12 5l4.5 7L21 8l-1.6 10H4.6L3 8Z"/></svg>';
  function summaryHead(box, updatedAt) {
    var h = el('p', 'mem-profile-h');
    var ic = el('span', 'mem-profile-ic'); ic.setAttribute('aria-hidden', 'true'); ic.innerHTML = CROWN;
    h.appendChild(ic);
    h.appendChild(document.createTextNode('我对你的了解'));
    if (updatedAt) h.appendChild(el('span', 'mem-updated', '更新于 ' + ago(updatedAt)));
    box.appendChild(h);
  }
  function summaryRetry(box, label) {
    var b = el('button', 'mem-retry', label || '再试一次'); b.type = 'button';
    b.addEventListener('click', function () { sumRetry = 0; renderSummary(true); });
    box.appendChild(b);
  }
  /* Today 化（2026-12-14）：画像卡固定在记忆页顶部（静态容器 #summaryBox），更新时间可见；
     加载/空/失败/重写中都有明确状态，失败可重试，不再把整卡删掉装作没有。 */
  function renderSummary(force) {
    var box = document.getElementById('summaryBox');
    if (!box || sumBusy) return;
    /* scan() 高频触发时 15 秒内不重复拉画像；force（重试/重写轮询/数据变更失效后）不受限 */
    if (!force && sumLastAt && Date.now() - sumLastAt < 15000 && box.getAttribute('data-state')) return;
    if (box.querySelector('textarea')) { setTimeout(function () { renderSummary(force); }, 6000); return; } // 他正在写纠正，别把输入框刷掉
    sumBusy = true;
    if (force || !box.getAttribute('data-state')) {
      box.setAttribute('aria-busy', 'true');
      box.textContent = '';
      summaryHead(box, null);
      var sk = el('div', 'mem-skel'); sk.setAttribute('aria-hidden', 'true');
      sk.innerHTML = '<span class="sk"></span><span class="sk"></span><span class="sk mem-skel-short"></span>';
      box.appendChild(sk);
      box.appendChild(el('p', 'mem-state', '正在读我对你的了解…'));
    }
    api('GET', '/api/tomorrow/memory/summary').then(function (r) {
      sumBusy = false;
      if (r.ok && r.data) sumLastAt = Date.now();
      box.setAttribute('aria-busy', 'false');
      if (box.querySelector('textarea')) { setTimeout(function () { renderSummary(true); }, 6000); return; }
      var d = r.ok && r.data ? r.data : null;
      if (!d) {
        if (box.getAttribute('data-state') === 'fresh') return; // 已有画像时刷新失败不撤下旧内容
        box.setAttribute('data-state', 'error');
        box.textContent = '';
        summaryHead(box, null);
        box.appendChild(el('p', 'mem-state', '我对你的了解暂时没取到，你的记忆都还在下面。'));
        summaryRetry(box);
        return;
      }
      box.setAttribute('data-state', d.state || '');
      box.textContent = '';
      summaryHead(box, d.state === 'fresh' || d.state === 'stale' ? d.updatedAt : null);
      if (d.state === 'fresh') {
        (d.sections && d.sections.length ? d.sections : [{ title: '', text: d.text }]).forEach(function (sec) {
          var p = el('p', 'mem-profile-p');
          if (sec.title) p.appendChild(el('b', '', you(sec.title) + '　'));
          p.appendChild(document.createTextNode(you(sec.text)));
          box.appendChild(p);
        });
        box.appendChild(el('p', 'mem-profile-note',
          (d.updating ? '正在补上你新记的 · ' : '') + '只根据下面的记忆写，你删改记忆后我会重写。'));
        addCorrect(box);
      } else if (d.state === 'stale' || d.updating) {
        box.appendChild(el('p', 'mem-state', '你最近改过记忆，我正在按现在的记忆重写这一段…'));
        summaryRetry(box, '看看写好没有');
      } else if (d.state === 'none') {
        box.appendChild(el('p', 'mem-state', '你的记忆已经记下了，我还在把它们整理成一段话。'));
        summaryRetry(box, '看看整理好没有');
      } else {
        box.appendChild(el('p', 'mem-state', '我还在慢慢了解你。平时随口说说你的事，或者说“记住：……”，这里就会慢慢长出来。'));
      }
      // 后台在重写：过一会儿再取一次（最多 3 次）
      if (d.updating && sumRetry < 3) { sumRetry++; setTimeout(function () { renderSummary(true); }, 6000); } else if (!d.updating) sumRetry = 0;
    });
  }
  // B4：画像哪里不对 → 他的原话记成一条「你说的」记忆，旧说法失效，画像立刻重写（画像不能直接手改：只能由记忆写出来）
  function addCorrect(box) {
    var link = el('button', 'mem-fix-btn', '哪里不对？'); link.type = 'button'; link.setAttribute('data-sum-fix', '');
    link.addEventListener('click', function () {
      if (box.querySelector('textarea')) return;
      var ta = el('textarea', 'mem-fix-input'); ta.maxLength = 300; ta.rows = 2; ta.placeholder = '直接说正确的，如「我已经搬到上海了」';
      ta.setAttribute('aria-label', '说说哪里不对');
      var ok = el('button', 'btn btn-primary mem-fix-ok', '改好了'); ok.type = 'button';
      ok.addEventListener('click', function () {
        var text = (ta.value || '').trim(); if (text.length < 2) { ta.focus(); return; }
        ok.disabled = true;
        api('POST', '/api/tomorrow/memory/summary', { text: text }).then(function (r) {
          ok.disabled = false;
          if (!r.ok) { toast('没改成：' + ((r.data && r.data.message) || '请稍后再试') + '（什么都没变）'); return; }
          toast(r.data && r.data.sensitive ? '记下了。这条涉及健康/财务等隐私，不写进画像，你问到时我才会用' : '记下了，正在按这条重写「我对你的了解」');
          ta.remove(); ok.remove(); sumRetry = 0; setTimeout(renderSummary, 3000);
          try { document.dispatchEvent(new Event('tomorrow:data-changed')); } catch (_) {}
        });
      });
      box.appendChild(ta); box.appendChild(ok); ta.focus();
    });
    box.appendChild(link);
  }
  var scanQueued = false;
  function scan() {
    /* MutationObserver 一次渲染能连触发很多次：合并成一次，删除按钮照常挂，
       画像/已过时各自再有 15 秒节流 + 在途去重，切 tab 不无谓重拉。 */
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(function () {
      scanQueued = false;
      renderSummary();
      renderSuperseded();
      var list = document.getElementById('factList'); if (!list) return;
      Array.prototype.forEach.call(list.querySelectorAll('.mem-item[data-fact-id]'), attach);
    }, 0);
  }
  // ---- 聊天里长按 →「删除这条」（只对自己说的话）：按原文删服务端所有同句原话 + 撤下由它抽出的待确认候选 + 留删除指纹 ----
  var lastMsg = null;
  function track(e) { var b = e.target && e.target.closest && e.target.closest('#chatBody .bubble'); if (b) lastMsg = b.closest('.msg'); }
  function forgetMsg(text) {
    return token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }; if (tk) h['x-p5-session'] = tk;
      return fetch('/api/tomorrow/messages', { method: 'DELETE', headers: h, body: JSON.stringify({ text: text }) });
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }, function () { return { ok: r.ok, data: null }; }); })
      .catch(function () { return { ok: false, data: null }; });
  }
  function setupMsgDelete() {
    var card = document.getElementById('mmCard'), menu = document.getElementById('msgMenu');
    if (!card || !menu || card.querySelector('[data-mm-del]')) return;
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('contextmenu', track, true);
    var btn = el('button', 'mm-act', '删除这条'); btn.type = 'button'; btn.setAttribute('data-mm-del', '');
    card.appendChild(btn);
    var sync = function () { btn.hidden = !(lastMsg && lastMsg.classList.contains('user')); };
    if (typeof MutationObserver === 'function') new MutationObserver(sync).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
    btn.addEventListener('click', function () {
      var msg = lastMsg; var b = msg && msg.querySelector('.bubble');
      var text = b ? (b.textContent || '').trim() : '';
      var scrim = document.getElementById('mmScrim'); if (scrim) scrim.click();
      if (!text || text === REDACTED_TEXT) return;
      if (!window.confirm('删除这句话？聊天记录里会换成「已删除」，我以后也不会再从聊天里把它翻出来；由它记下的待确认候选一并撤掉。已经确认进记忆的，请到记忆页删。')) return;
      forgetMsg(text).then(function (r) {
        if (!r.ok) { toast('没删成：' + ((r.data && r.data.message) || '请稍后再试') + '（什么都没变）'); return; }
        scrubLocal([text]);
        toast('已删除这句话' + (r.data && r.data.candidates ? '，并撤下了 ' + r.data.candidates + ' 条待确认的记忆' : ''));
        try { document.dispatchEvent(new Event('tomorrow:data-changed')); } catch (_) {}
      });
    });
  }
  function start() {
    setupMsgDelete();
    /* 数据真变了（删/改/记新记忆）就失效节流，下一次 scan 立刻重拉画像与已过时 */
    document.addEventListener('tomorrow:data-changed', function () { sumLastAt = 0; supLastAt = 0; });
    scan();
    var list = document.getElementById('factList');
    if (list && typeof MutationObserver === 'function') new MutationObserver(scan).observe(list, { childList: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
