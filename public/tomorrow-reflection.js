// 凌晨反思对用户可见（cc 2026-12-07）：记忆页顶部一条「昨晚我整理了一遍记忆：…」。
// 数据：GET /api/tomorrow/nightly/latest（只读、只看自己的；36 小时内没整理就不显示）。
// 独立小文件，不往 tomorrow.html 堆代码（行数门）；文本一律 textContent，不拼 HTML。
// Y2（2026-12-07）：页面开着跨过有效期后再点「对/不对」→ 后端 404 nightly.expired。
// 这时要让用户看到「这条推断已过期」，把按钮撤掉；只有网络/5xx 这类暂时失败才说「可以再点一次」。
(function () {
  'use strict';
  var shown = false;
  function token() {
    if (typeof window !== 'undefined' && typeof window.__tmSessionToken === 'function') return window.__tmSessionToken(); // 12-10：与页面共用一份会话令牌
    return fetch('/api/tomorrow/session', { method: 'POST', cache: 'no-store', headers: { 'X-Requested-With': 'fetch' } })
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { return j && j.token; }).catch(function () { return null; });
  }
  // 返回 {ok:true} / {ok:false,status,code}：失败也要把状态码与 error code 带回来，
  // 前端才能分清"已过期（再点也不会成功）"和"暂时失败（可以再点一次）"。
  function send(factId, verdict) {
    return token().then(function (tk) {
      var h = { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }; if (tk) h['x-p5-session'] = tk;
      return fetch('/api/tomorrow/nightly/latest', { method: 'POST', headers: h, body: JSON.stringify({ factId: factId, verdict: verdict }) });
    }).then(function (r) {
      if (!r) return { ok: false, status: 0 };
      if (r.ok) return { ok: true };
      return r.json().then(function (body) {
        return { ok: false, status: r.status, code: body && body.code };
      }).catch(function () { return { ok: false, status: r.status }; });
    }).catch(function () { return { ok: false, status: 0 }; });
  }
  // 三态归类：ok / expired / retry。只认成功后端给的 code；旧服务端（404 无 code）同样按"永不会成功"归 expired。
  function verdictFailureKind(res) {
    if (!res) return 'retry';
    if (res.ok) return 'ok';
    if (res.code === 'nightly.expired') return 'expired';
    if (res.status === 404) return 'expired';
    return 'retry';
  }
  var EXPIRED_TEXT = '这条推断已过期，不能再确认了。';
  // 点完按钮后的呈现（纯函数，便于单测）：成功 → 结论句；过期 → 撤掉按钮并明说已过期；暂时失败 → 恢复按钮提示可再点。
  function applyVerdictOutcome(res, verdict, row, t, shownText) {
    var kind = verdictFailureKind(res);
    if (kind === 'ok') {
      row.textContent = verdict === 'confirm' ? '好，记下了（来源：夜间整理 · 你确认的）。' : '好，这条撤下了，不会再用。';
    } else if (kind === 'expired') {
      row.textContent = EXPIRED_TEXT;
    } else {
      t.textContent = '我猜的：' + shownText + '（刚才没处理成，可以再点一次）';
    }
    return kind;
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
          send(f.factId, b[0]).then(function (res) {
            var kind = applyVerdictOutcome(res, b[0], row, t, shownText);
            // 只有暂时失败才恢复按钮；过期时 row 已被替换成「已过期」，按钮不再出现。
            if (kind === 'retry') btns.querySelectorAll('button').forEach(function (x) { x.disabled = false; });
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
