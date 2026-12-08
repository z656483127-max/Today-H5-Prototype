// 记忆页「删除」+ 聊天消息「删除这条」（cc 2026-12-08，用户拍板：默认保留聊天记录，另给「同时删除聊天里相关的原话」选项）。
// 独立小文件，不往 tomorrow.html 堆代码（行数门）；文本一律 textContent，不拼 HTML。
// 每条远端事实（.mem-item[data-fact-id]）挂一个「删除」按钮 → 行内确认（带勾选框，默认不勾）→
// DELETE /api/tomorrow/memory/:id {mode:'clear', withRaw}。勾了的话，服务端把命中的原话（和紧跟的复述回复）
// 换成占位，这里再把本机缓存的聊天记录同步换掉，免得设备上还留着原文。
(function () {
  'use strict';
  var REDACTED_TEXT = '（这条已按你的要求删除）';
  function token() {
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
    btn.addEventListener('click', function (e) { e.stopPropagation(); box.hidden = false; item.classList.add('open'); });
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
  function scan() {
    var list = document.getElementById('factList'); if (!list) return;
    Array.prototype.forEach.call(list.querySelectorAll('.mem-item[data-fact-id]'), attach);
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
    scan();
    var list = document.getElementById('factList');
    if (list && typeof MutationObserver === 'function') new MutationObserver(scan).observe(list, { childList: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
