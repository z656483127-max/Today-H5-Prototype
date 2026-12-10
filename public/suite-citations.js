// 官方服务端联网工具（DeepSeek deepseek_web_search / deepseek_read_url）的聊天呈现。
// 独立文件：tomorrow.html 有行数门（只许减不许增），引用行/工具提示的 DOM+样式都放这里，
// 页面只保留一个 <script> 引入与两处单行调用。
//   · tool.result(suite:true) → 一条轻提示「已联网搜索 · N 个来源」/「已阅读链接」（同一气泡只更新不堆行）；
//   · citations              → 回答下方「参考来源 · N」+ 可点开的来源 chip（新窗口，rel=noopener）；
//   · suite.fallback         → 「这轮联网没成功，已按普通对话回答」。
// 正文仍只由 message.delta 渲染，本文件绝不碰消息正文。
(function () {
  'use strict';
  var CSS = [
    '.suite-note{display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;color:var(--color-ink-2)}',
    '.suite-note .sn-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--color-brand)}',
    '.citations-note{display:flex;flex-direction:column;gap:4px;margin-top:8px;font-size:12px;color:var(--color-ink-2)}',
    '.citations-note .ct-title{font-weight:600}',
    '.citations-note .ct-list{display:flex;flex-wrap:wrap;gap:6px}',
    '.citation-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;min-height:26px;padding:2px 9px;border:1px solid var(--color-line);border-radius:var(--radius-full);background:#fff;color:inherit;text-decoration:none}',
    '.citation-chip .ct-idx{flex:none;font-variant-numeric:tabular-nums;color:rgba(60,60,67,.55)}',
    '.citation-chip .ct-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}',
  ].join('\n');
  function injectCss() {
    if (document.querySelector('style[data-suite-citations]')) return;
    var style = document.createElement('style');
    style.setAttribute('data-suite-citations', '1');
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }
  function scroll() {
    try { if (typeof window.scrollDrawer === 'function') window.scrollDrawer(); } catch (_) { /* 页面滚动辅助不可用不影响内容 */ }
  }
  function suiteToolText(data) {
    var d = data || {};
    if (d.ok === false) return '联网工具没跑通' + (d.error ? ('（' + String(d.error).slice(0, 32) + '）') : '') + '，继续按现有信息回答';
    if (Number(d.resultCount) > 0) return '已联网搜索 · ' + Number(d.resultCount) + ' 个来源';
    if (d.url) return '已阅读链接';
    return '已联网检索';
  }
  function addToolNote(wrap, data) {
    if (!wrap) return null;
    var row = wrap.querySelector('[data-suite-note]');
    if (!row) {
      row = document.createElement('div');
      row.className = 'suite-note';
      row.setAttribute('data-suite-note', '1');
      var dot = document.createElement('span'); dot.className = 'sn-dot'; row.appendChild(dot);
      var txt = document.createElement('span'); txt.setAttribute('data-suite-text', '1'); row.appendChild(txt);
      wrap.appendChild(row);
    }
    var line = row.querySelector('[data-suite-text]');
    if (line) line.textContent = suiteToolText(data);
    scroll();
    return row;
  }
  function citationHost(url) {
    try { return new URL(String(url)).hostname.replace(/^www\./i, ''); } catch (_) { return ''; }
  }
  function render(wrap, citations) {
    if (!wrap || !Array.isArray(citations) || !citations.length) return null;
    injectCss();
    var row = wrap.querySelector('[data-citations-note]');
    if (row && row.parentNode) row.parentNode.removeChild(row);
    row = document.createElement('div');
    row.className = 'citations-note';
    row.setAttribute('data-citations-note', '1');
    var head = document.createElement('div'); head.className = 'ct-title';
    var list = document.createElement('div'); list.className = 'ct-list';
    var shown = 0;
    citations.forEach(function (c) {
      if (!c || typeof c.url !== 'string' || !/^https?:\/\//i.test(c.url)) return;
      var a = document.createElement('a');
      a.className = 'citation-chip';
      a.href = c.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.title = String(c.title || c.url);
      var idx = document.createElement('span'); idx.className = 'ct-idx'; idx.textContent = String(shown + 1); a.appendChild(idx);
      var txt = document.createElement('span'); txt.className = 'ct-text';
      txt.textContent = String(c.title || citationHost(c.url) || c.url);
      a.appendChild(txt);
      list.appendChild(a); shown += 1;
    });
    if (!shown) return null;
    head.textContent = '参考来源 · ' + shown;
    row.appendChild(head); row.appendChild(list); wrap.appendChild(row);
    scroll();
    return row;
  }
  function fallback(wrap) {
    if (!wrap) return null;
    var row = wrap.querySelector('[data-suite-fallback]');
    if (!row) {
      row = document.createElement('div');
      row.className = 'suite-note';
      row.setAttribute('data-suite-fallback', '1');
      wrap.appendChild(row);
    }
    row.textContent = '这轮联网没成功，已按普通对话回答';
    scroll();
    return row;
  }
  injectCss();
  window.SuiteCitations = { render: render, tool: addToolNote, fallback: fallback, host: citationHost };
})();
