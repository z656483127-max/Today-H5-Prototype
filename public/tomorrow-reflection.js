// 凌晨反思对用户可见（cc 2026-12-07）：记忆页顶部一条「昨晚我整理了一遍记忆：…」。
// 数据：GET /api/tomorrow/nightly/latest（只读、只看自己的；36 小时内没整理就不显示）。
// 独立小文件，不往 tomorrow.html 堆代码（行数门）；文本一律 textContent，不拼 HTML。
(function () {
  'use strict';
  var shown = false;
  function token() {
    return fetch('/api/tomorrow/session', { method: 'POST', cache: 'no-store', headers: { 'X-Requested-With': 'fetch' } })
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { return j && j.token; }).catch(function () { return null; });
  }
  function send(factId, verdict) {
    return token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }; if (tk) h['x-p5-session'] = tk;
      return fetch('/api/tomorrow/nightly/latest', { method: 'POST', headers: h, body: JSON.stringify({ factId: factId, verdict: verdict }) });
    }).then(function (r) { return !!(r && r.ok); }).catch(function () { return false; });
  }
  function render(page, d) {
    var box = document.createElement('div');
    box.className = 'nightly-digest';
    box.setAttribute('role', 'status');
    box.style.cssText = 'display:block;grid-column:1/-1;font-size:13px;line-height:1.6;padding:10px 12px;border-radius:12px;background:var(--color-surface-2,rgba(0,0,0,.04));margin:8px 0';
    var head = document.createElement('div'); head.textContent = d.line; box.appendChild(head);
    var lines = [];
    (d.merged || []).slice(0, 3).forEach(function (t) { lines.push('合并成：' + t); });
    (d.expired || []).slice(0, 3).forEach(function (t) { lines.push('过期移走：' + t); });
    lines.forEach(function (t) { var p = document.createElement('div'); p.style.cssText = 'opacity:.7;font-size:12px'; p.textContent = '· ' + t; box.appendChild(p); });
    // Today「我猜的，等你确认」：对 → 另存为你确认的事实；不对 → 撤下，不再用
    (d.inferred || []).forEach(function (f) {
      var row = document.createElement('div'); row.setAttribute('data-inference', f.factId);
      row.style.cssText = 'margin-top:6px;font-size:12px';
      var shownText = String(f.text).replace(/^（我猜）/, '').replace(/[，,]?中间过程待核对。?$/, '');
      var t = document.createElement('div'); t.textContent = '我猜的：' + shownText + '——对吗？'; row.appendChild(t);
      var btns = document.createElement('div'); btns.style.cssText = 'display:flex;gap:8px;margin-top:4px';
      [['confirm', '对，记下'], ['deny', '不对']].forEach(function (b) {
        var el = document.createElement('button'); el.type = 'button'; el.className = 'btn btn-ghost'; el.textContent = b[1];
        el.setAttribute('data-verdict', b[0]); el.style.cssText = 'font-size:12px;padding:4px 10px';
        el.addEventListener('click', function () {
          btns.querySelectorAll('button').forEach(function (x) { x.disabled = true; });
          send(f.factId, b[0]).then(function (ok) {
            if (ok) { row.textContent = b[0] === 'confirm' ? '好，记下了（来源：夜间整理 · 你确认的）。' : '好，这条撤下了，不会再用。'; }
            else { btns.querySelectorAll('button').forEach(function (x) { x.disabled = false; }); t.textContent = '我猜的：' + shownText + '（刚才没处理成，可以再点一次）'; }
          });
        });
        btns.appendChild(el);
      });
      row.appendChild(btns); box.appendChild(row);
    });
    var strip = page.querySelector('.strip');
    if (strip && strip.parentNode) strip.parentNode.insertBefore(box, strip.nextSibling); else page.insertBefore(box, page.firstChild);
  }
  function load() {
    var page = document.getElementById('page-memory');
    if (shown || !page || !page.classList.contains('active')) return;
    shown = true;
    token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch' }; if (tk) h['x-p5-session'] = tk;
      return fetch('/api/tomorrow/nightly/latest', { headers: h, cache: 'no-store' });
    }).then(function (r) { return r && r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.digest && j.digest.line) render(page, j.digest); })
      .catch(function () {});
  }
  function watch() {
    var page = document.getElementById('page-memory');
    if (!page || typeof MutationObserver !== 'function') return;
    new MutationObserver(load).observe(page, { attributes: true, attributeFilter: ['class'] });
    load();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
})();
