/* public/tomorrow-inspiration.js —— W4 今晚冲刺：对话页「灵感」预设提示
   独立小文件（IIFE / 零 import / 零依赖 / ES5）。只做一件事：
     在输入区上方注入一行「灵感」入口 + 预设提示卡；点某条预设 → 填进 #composerInput 并聚焦，让用户改完再发。
   不直接发送、不发请求、不依赖 LLM、不遮挡现有快捷问（位于 #chatBody 与 #composer 之间，收起只占一行）。
   开合状态记在 localStorage（tomorrow.inspiration.v1），下次进来保持上次状态。 */
(function () {
  'use strict';
  var STORE_KEY = 'tomorrow.inspiration.v1';
  /* 预设覆盖真实能力：记事实 / 整理安排 / 周复盘 / 拆待办 / 生成提案文档 / 可视化页（6 条，390 宽正好 3 行不挤） */
  var PROMPTS = [
    '帮我记一件事',
    '整理今天的安排',
    '把这周复盘一下',
    '给这件事列个待办计划',
    '生成一份提案文档',
    '把今天的安排做成可视化页'
  ];
  var ICON_SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 3.5l1.8 4.9 4.9 1.8-4.9 1.8L11 16.9 9.2 12 4.3 10.2l4.9-1.8L11 3.5Z"/><path d="M18.5 15.2l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1Z"/></svg>';
  var ICON_CHEV = '<svg class="tmn-insp-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  var bar = null, toggle = null, panel = null;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function toast(msg) {
    if (typeof window.showToast === 'function') { try { window.showToast(msg, 2200); return; } catch (e) {} }
    var old = document.getElementById('tmnToast');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var el = document.createElement('div');
    el.id = 'tmnToast'; el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:70;max-width:86vw;padding:10px 14px;border-radius:12px;background:rgba(20,20,20,.9);color:#fff;font-size:14px;line-height:1.45;text-align:center';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2600);
  }
  function readOpen() {
    try {
      var v = localStorage.getItem(STORE_KEY);
      if (v === 'closed') { return false; }
      if (v === 'open') { return true; }
    } catch (e) {}
    return true; /* 首次进来展开：7 条预设一眼可见；收起后记住，下次保持收起 */
  }
  function saveOpen(open) {
    try { localStorage.setItem(STORE_KEY, open ? 'open' : 'closed'); } catch (e) {}
  }
  function setOpen(open, remember) {
    if (!panel || !toggle) { return; }
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (remember) { saveOpen(open); }
  }

  /* 点预设：只填输入框 + 聚焦 + 把光标放到末尾；不提交、不抢发。输入框不可用则 Toast。 */
  function pick(text) {
    var input = document.getElementById('composerInput');
    var usable = !!(input && !input.disabled && !input.readOnly);
    if (usable) {
      var rect = input.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { usable = false; } /* 所在页不可见/未挂载 */
    }
    if (!usable) { toast('输入框暂时不可用，稍后再试'); return; }
    input.value = text;
    try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {} /* 触发原 autoGrow / 发送按钮态 */
    try { input.focus({ preventScroll: false }); } catch (e2) { try { input.focus(); } catch (e3) {} }
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e4) {}
    setOpen(false, true); /* 填完先收起，输入区不被占着；下次仍可点「灵感」再开 */
  }

  function build() {
    if (document.getElementById('tmInsp')) { bar = document.getElementById('tmInsp'); return true; }
    var page = document.getElementById('page-chat');
    var composer = document.getElementById('composer');
    if (!page || !composer || composer.parentNode !== page) { return false; }
    bar = document.createElement('div');
    bar.id = 'tmInsp';
    bar.className = 'tmn-insp';
    bar.setAttribute('data-tmn-insp', '1');
    bar.innerHTML = '<button type="button" class="tmn-insp-toggle" id="tmInspToggle" aria-expanded="false" aria-controls="tmInspPanel">' +
        '<span class="tmn-insp-ic">' + ICON_SPARK + '</span><span class="tmn-insp-name">灵感</span>' +
        '<span class="tmn-insp-hint">点一下填进输入框，改完再发</span>' + ICON_CHEV + '</button>' +
      '<div class="tmn-insp-panel" id="tmInspPanel" role="group" aria-label="灵感预设提示" hidden></div>';
    panel = bar.querySelector('#tmInspPanel');
    toggle = bar.querySelector('#tmInspToggle');
    var html = '<div class="tmn-insp-grid">';
    PROMPTS.forEach(function (p) {
      html += '<button type="button" class="tmn-insp-chip" data-tmn-prompt="' + esc(p) + '">' + esc(p) + '</button>';
    });
    html += '</div>';
    panel.innerHTML = html; /* 全部是静态文案，仍逐条 esc；动态内容一律 textContent */
    composer.parentNode.insertBefore(bar, composer); /* 位于 #chatBody 与 #composer 之间，不盖住消息/快捷问 */
    toggle.addEventListener('click', function () { setOpen(panel.hidden, true); });
    panel.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-tmn-prompt]') : null;
      if (!b || !panel.contains(b)) { return; }
      pick(b.getAttribute('data-tmn-prompt') || '');
    });
    setOpen(readOpen(), false);
    return true;
  }

  var retryTimer = null;
  function init() {
    if (build()) { return; }
    /* 正常 defer 时 DOM 已就绪；极端情况下（脚本被提前/页面模板改动）短暂重试几次，不改变现有加载顺序 */
    var n = 0;
    retryTimer = setInterval(function () {
      n += 1;
      if (build() || n >= 20) { clearInterval(retryTimer); retryTimer = null; }
    }, 250);
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
})();
