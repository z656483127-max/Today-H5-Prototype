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
  function render(page, d) {
    var box = document.createElement('div');
    box.className = 'nightly-digest';
    box.setAttribute('role', 'status');
    box.style.cssText = 'display:block;grid-column:1/-1;font-size:13px;line-height:1.6;padding:10px 12px;border-radius:12px;background:var(--color-surface-2,rgba(0,0,0,.04));margin:8px 0';
    var head = document.createElement('div'); head.textContent = d.line; box.appendChild(head);
    var lines = [];
    (d.merged || []).slice(0, 3).forEach(function (t) { lines.push('合并成：' + t); });
    (d.expired || []).slice(0, 3).forEach(function (t) { lines.push('过期移走：' + t); });
    (d.inferred || []).forEach(function (f) { lines.push('我猜的（下面能确认或删掉）：' + f.text); });
    lines.forEach(function (t) { var p = document.createElement('div'); p.style.cssText = 'opacity:.7;font-size:12px'; p.textContent = '· ' + t; box.appendChild(p); });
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
