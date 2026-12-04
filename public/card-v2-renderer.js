// 任务：五层卡片渲染器（任务 #3）- card-v2-renderer.js
// 日期：2026-12-04
// 数据来源：server/tomorrow/judge/contract/CARD-SCHEMA.md（CARD-SCHEMA v2）

(function (global) {
  'use strict';

  // [开始] 常量 VERSION（契约版本）
  var VERSION = 2;
  var MANIFEST_VERSION = 3;
  var MAX_DEPTH = 8;
  var MAX_NODES = 256;
  var MAX_JSON_BYTES = 256 * 1024;
  var MAX_ACTIONS = 20;
  var MAX_CHART_POINTS = 1000;
  var FEEDBACK_URL = '/api/tomorrow/manage/feedback';
  // [结束] 常量 VERSION

  // [开始] 常量 ACCENTS（11 个色板）
  var ACCENTS = ['sky', 'teal', 'cyan', 'amber', 'rose', 'emerald', 'indigo', 'red', 'green', 'slate', 'orange'];
  var ACTION_COLORS = ['sky', 'red'];
  var ACTION_NAMES = ['chat.composer.fill', 'web.open', 'connector.navigate'];
  var FEEDBACK_KINDS = ['useful', 'not_interested', 'adjust', 'report'];
  var MOUNTS = ['footer', 'inline', 'icon'];
  var LEAF_TYPES = ['checklist', 'callout', 'text', 'list', 'kv', 'quote', 'timeline', 'table', 'progress', 'image', 'link', 'divider', 'spacer', 'badge', 'chip', 'icon'];
  var COMPOSITE_TYPES = ['statTile', 'newsRow', 'stageBadge', 'dotStreak', 'eventRow', 'progressGroup', 'expandable', 'chart'];
  var SLOT_KEYS = ['actions', 'updatedAt'];
  // [结束] 常量 ACCENTS

  // [开始] 函数 apiGet（v3 纪律，原样保留）
  async function apiGet(path) { try { const r = await fetch(path, { credentials: 'include', headers: { 'X-Requested-With': 'fetch'}}); if (!r.ok) throw new Error('http ' + r.status); return await r.json();} catch (e) { return null;}}
  // [结束] 函数 apiGet

  // [开始] 函数 apiPost（反馈专用，同风格 POST JSON）
  async function apiPost(path, body) { try { const r = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error('http ' + r.status); return await r.json(); } catch (e) { return null; } }
  // [结束] 函数 apiPost

  // [开始] 函数 isPlainObject（判断纯对象）
  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
  // [结束] 函数 isPlainObject

  // [开始] 函数 makeEl（创建元素并设置类名与文本）
  function makeEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) { el.className = className; }
    if (text !== undefined && text !== null) { el.textContent = String(text); }
    return el;
  }
  // [结束] 函数 makeEl

  // [开始] 函数 isValidHexColor（严格校验十六进制颜色）
  function isValidHexColor(value) {
    return typeof value === 'string' && /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(value);
  }
  // [结束] 函数 isValidHexColor

  // [开始] 函数 isValidHttpUrl（只允许 http/https 链接）
  function isValidHttpUrl(value) {
    if (typeof value !== 'string') { return false; }
    var lower = value.toLowerCase();
    if (lower.indexOf('javascript:') === 0 || lower.indexOf('data:') === 0 || lower.indexOf('file:') === 0) { return false; }
    try {
      var url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch (e) { return false; }
  }
  // [结束] 函数 isValidHttpUrl

  // [开始] 函数 isValidIsoWithZone（只接受带时区可解析 ISO 时间戳）
  function isValidIsoWithZone(value) {
    if (typeof value !== 'string') { return false; }
    if (!/[Zz]|[+-]\d{2}:?\d{2}$/.test(value)) { return false; }
    var time = Date.parse(value);
    return !isNaN(time);
  }
  // [结束] 函数 isValidIsoWithZone

  // [开始] 函数 inRange（校验字段化数值范围）
  function inRange(value, min, max) {
    return typeof value === 'number' && isFinite(value) && value >= min && value <= max;
  }
  // [结束] 函数 inRange

  // [开始] 函数 ensureStyle（注入渲染器自带样式，只注入一次）
  function ensureStyle() {
    if (typeof document === 'undefined') { return; }
    if (document.getElementById('card-v2-style')) { return; }
    var style = document.createElement('style');
    style.id = 'card-v2-style';
    style.textContent = [
      ':root{',
      '--color-bg:#f2f2f7;--color-ink:#1d1d1f;--color-ink-2:#6e6e73;--color-brand:#0071e3;',
      '--text-sm:13px;--text-xs:11px;--radius:10px;',
      '--radius-card:16px;--radius-btn:10px;--radius-badge:6px;',
      '--shadow-card:0 2px 16px rgba(0,0,0,0.08);',
      '--pad-card:20px;--border-card:1px solid rgba(0,0,0,0.04);',
      '--font-weight-title:600;--font-weight-body:400;',
      '--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-5:24px;--space-6:32px;',
      '--text-title:20px;--text-card-title:17px;',
      '--transition-fast:150ms ease-out;--transition-med:200ms ease-out;',
      '--accent-sky:#0a84ff;--accent-teal:#64d2ff;--accent-cyan:#32ade6;--accent-amber:#ff9f0a;',
      '--accent-rose:#ff375f;--accent-emerald:#30d158;--accent-indigo:#5e5ce6;--accent-red:#ff453a;',
      '--accent-green:#34c759;--accent-slate:#8e8e93;--accent-orange:#ff6a00;',
      '--color-card:#ffffff;--color-border:#e5e5ea;--color-success:#34c759;--color-danger:#ff3b30;',
      '--color-muted:#8e8e93;--text-lg:20px;--text-md:16px;--text-base:15px;',
      '--gap-xs:6px;--gap-sm:8px;--gap-md:12px;--gap-lg:16px;--pad-sm:10px;--pad-md:12px;--pad-lg:16px;',
      '--radius-sm:8px;--line-height:1.55;--font-stack:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;',
      '}',
      '[data-theme="dark"]{--color-bg:#000000;--color-ink:#f5f5f7;--color-ink-2:#a1a1a6;--color-card:#1c1c1e;--color-border:#38383a;--shadow-card:0 2px 16px rgba(0,0,0,0.4);--border-card:1px solid rgba(255,255,255,0.08);}',
      '.card-v2{background:var(--color-card);color:var(--color-ink);border:var(--border-card);border-radius:var(--radius-card);box-shadow:var(--shadow-card);padding:var(--pad-card);font-family:var(--font-stack);font-size:var(--text-base);line-height:var(--line-height);box-sizing:border-box;}',
      '.card-v2 *{box-sizing:border-box;}',
      '.card-v2-surface-gradient{background:linear-gradient(var(--card-v2-gradient-angle,135deg),var(--card-v2-gradient-from),var(--card-v2-gradient-to));}',
      '.card-v2-header,.card-v2-title{font-size:var(--text-lg);font-weight:var(--font-weight-title);}',
      '.card-v2-subtitle{font-size:var(--text-sm);color:var(--color-ink-2);}',
      '.card-v2-body{display:flex;flex-direction:column;gap:var(--gap-md);}',
      '.card-v2-footer{display:flex;flex-wrap:wrap;gap:var(--gap-sm);align-items:center;margin-top:var(--gap-md);}',
      '.card-v2-container-row{display:flex;gap:var(--gap-md);}',
      '.card-v2-container-col{display:flex;flex-direction:column;gap:var(--gap-md);}',
      '.card-v2-container-grid{display:grid;gap:var(--gap-md);}',
      '.card-v2-text{font-size:var(--text-base);}',
      '.card-v2-list{margin:0;padding-left:var(--pad-lg);line-height:1.6;}',
      '.card-v2-kv{display:grid;grid-template-columns:auto 1fr;gap:var(--gap-xs) var(--gap-md);font-size:var(--text-sm);line-height:1.6;}',
      '.card-v2-kv dt{color:var(--color-ink-2);}.card-v2-kv dd{margin:0;}',
      '.card-v2-callout{padding:var(--pad-md);border-radius:var(--radius-sm);border:1px solid var(--color-border);font-size:var(--text-sm);}',
      '.card-v2-quote{margin:0;padding-left:var(--pad-md);border-left:3px solid var(--color-brand);color:var(--color-ink-2);}',
      '.card-v2-timeline{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:var(--gap-sm);}',
      '.card-v2-timeline time{font-size:var(--text-xs);color:var(--color-ink-2);margin-right:var(--gap-sm);}',
      '.card-v2-table{width:100%;border-collapse:collapse;font-size:var(--text-sm);}',
      '.card-v2-table th,.card-v2-table td{border:1px solid var(--color-border);padding:var(--pad-sm);text-align:left;}',
      '.card-v2-progress{font-size:var(--text-sm);}.card-v2-progress-track{height:8px;background:var(--color-bg);border-radius:var(--radius-sm);overflow:hidden;margin-top:var(--gap-xs);}',
      '.card-v2-progress-fill{height:100%;background:var(--color-brand);}',
      '.card-v2-badge,.card-v2-chip{display:inline-block;font-size:var(--text-xs);padding:2px 8px;border-radius:var(--radius-badge);border:1px solid var(--color-border);color:var(--color-ink-2);}',
      '.card-v2-divider{border:none;border-top:1px solid var(--color-border);margin:var(--gap-sm) 0;}',
      '.card-v2-link{color:var(--color-brand);font-size:var(--text-sm);}',
      '.card-v2-image{max-width:100%;border-radius:var(--radius-sm);}',
      '.card-v2-checklist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:var(--gap-xs);font-size:var(--text-sm);}',
      '.card-v2-stat-tile{padding:var(--pad-md);border:1px solid var(--color-border);border-radius:var(--radius);}',
      '.card-v2-stat-value{font-size:var(--text-lg);font-weight:700;}',
      '.card-v2-stat-label{font-size:var(--text-xs);color:var(--color-ink-2);}',
      '.card-v2-stat-delta{font-size:var(--text-xs);}',
      '.card-v2-news-row{padding:var(--pad-md);border:1px solid var(--color-border);border-radius:var(--radius);}',
      '.card-v2-news-title{font-weight:var(--font-weight-title);font-size:var(--text-base);}',
      '.card-v2-news-desc{font-size:var(--text-sm);color:var(--color-ink-2);}',
      '.card-v2-news-meta{font-size:var(--text-xs);color:var(--color-ink-2);}',
      '.card-v2-stage-badge{display:inline-flex;gap:var(--gap-sm);align-items:center;font-size:var(--text-sm);}',
      '.card-v2-dot-streak{display:flex;gap:var(--gap-xs);}',
      '.card-v2-dot{width:10px;height:10px;border-radius:50%;background:var(--color-border);}',
      '.card-v2-dot.is-done{background:var(--color-success);}.card-v2-dot.is-missed{background:var(--color-danger);}',
      '.card-v2-event-row{display:flex;gap:var(--gap-sm);font-size:var(--text-sm);}',
      '.card-v2-sparkline{display:flex;align-items:flex-end;gap:2px;height:48px;}',
      '.card-v2-spark-bar{flex:1;background:var(--color-brand);border-radius:2px 2px 0 0;min-height:2px;}',
      '.card-v2-expandable summary{cursor:pointer;font-size:var(--text-sm);font-weight:var(--font-weight-title);}',
      '.card-v2-actions{display:flex;flex-wrap:wrap;gap:var(--gap-sm);}',
      '.card-v2-action{font-size:var(--text-sm);font-weight:var(--font-weight-title);padding:8px 12px;border-radius:var(--radius-btn);border:1px solid var(--color-brand);background:var(--color-card);color:var(--color-brand);cursor:pointer;transition:background-color var(--transition-fast),opacity var(--transition-med),transform var(--transition-fast),filter var(--transition-fast);}',
      '.card-v2-action:hover{background:var(--color-bg);}',
      '.card-v2-action:active{transform:scale(0.98);}',
      '.card-v2-action:focus-visible{outline:2px solid var(--color-brand);outline-offset:2px;}',
      '.card-v2-action.is-primary{background:var(--color-brand);color:#ffffff;}',
      '.card-v2-action.is-primary:hover{background:var(--color-brand);filter:brightness(0.92);}',
      '.card-v2-action.is-red{border-color:var(--accent-red);color:var(--accent-red);}',
      '.card-v2-action.is-red.is-primary{background:var(--accent-red);color:#ffffff;}',
      '.card-v2-action-icon{padding:8px;min-width:36px;}',
      '.card-v2-density-coarse .card-v2-action{min-height:44px;}',
      '.card-v2-density-coarse .card-v2-feedback-btn{min-height:44px;}',
      '.card-v2-feedback{display:flex;flex-wrap:wrap;gap:var(--gap-sm);margin-top:var(--gap-md);}',
      '.card-v2-feedback-btn{font-size:var(--text-xs);padding:6px 10px;border-radius:var(--radius-btn);border:1px solid var(--color-border);background:var(--color-card);color:var(--color-ink-2);cursor:pointer;transition:background-color var(--transition-fast),opacity var(--transition-med),transform var(--transition-fast);}',
      '.card-v2-feedback-btn:hover{background:var(--color-bg);}',
      '.card-v2-feedback-btn:active{transform:scale(0.98);}',
      '.card-v2-feedback-btn:focus-visible{outline:2px solid var(--color-brand);outline-offset:2px;}',
      '.card-v2-feedback-btn:disabled{opacity:0.6;cursor:default;}',
      '.card-v2-feedback-note{font-size:var(--text-xs);color:var(--color-ink-2);margin-top:var(--gap-sm);}',
      '.card-v2-updated{font-size:var(--text-xs);color:var(--color-ink-2);}',
      '.card-v2-unknown{padding:var(--pad-md);border:1px dashed var(--color-danger);border-radius:var(--radius-sm);font-size:var(--text-sm);color:var(--color-danger);}',
      '.card-v2-accent-sky{--card-v2-accent:var(--accent-sky);}.card-v2-accent-teal{--card-v2-accent:var(--accent-teal);}',
      '.card-v2-accent-cyan{--card-v2-accent:var(--accent-cyan);}.card-v2-accent-amber{--card-v2-accent:var(--accent-amber);}',
      '.card-v2-accent-rose{--card-v2-accent:var(--accent-rose);}.card-v2-accent-emerald{--card-v2-accent:var(--accent-emerald);}',
      '.card-v2-accent-indigo{--card-v2-accent:var(--accent-indigo);}.card-v2-accent-red{--card-v2-accent:var(--accent-red);}',
      '.card-v2-accent-green{--card-v2-accent:var(--accent-green);}.card-v2-accent-slate{--card-v2-accent:var(--accent-slate);}',
      '.card-v2-accent-orange{--card-v2-accent:var(--accent-orange);}',
      '@media (prefers-reduced-motion: reduce){.card-v2 *{transition:none !important;}}',
      '.card-v2-action:disabled{opacity:0.6;cursor:default;}'
    ].join('\n');
    document.head.appendChild(style);
  }
  // [结束] 函数 ensureStyle

  // [开始] 函数 createContext（创建渲染上下文，收集 unknown）
  function createContext(card) {
    return {
      unknown: [],
      unknownBlocks: [],
      nodeCount: 0,
      actionMap: new Map(),
      actionIds: new Set(),
      dispatched: new Set(),
      cardId: card && card.id ? String(card.id) : '',
      version: card && card.version !== undefined ? card.version : 1,
      kind: card && card.kind ? String(card.kind) : '',
      feedbackNoteEl: null
    };
  }
  // [结束] 函数 createContext

  // [开始] 函数 recordUnknown（记录未知项）
  function recordUnknown(ctx, message) {
    ctx.unknown.push(String(message));
  }
  // [结束] 函数 recordUnknown

  // [开始] 函数 applyStyle（校验并应用样式层，只接受字段化数值）
  function applyStyle(node, el, ctx) {
    if (!isPlainObject(node.style)) { return true; }
    var style = node.style;
    var allowed = ['accent', 'tone', 'fontSizePx', 'radiusPx', 'gapPx', 'opacity', 'lineHeight', 'letterSpacingEm', 'color', 'backgroundColor', 'theme', 'density'];
    var keys = Object.keys(style);
    // CARD-SCHEMA rev3 分层拒绝：未知【样式】属性 fail-soft——只丢该属性、记 unknown、
    // 其余样式照常应用、卡片照常渲染；结构/块/动作未知仍 fail-closed（见 renderCard）。
    // 任务 #6（P1-1）：样式【值】非法同样 fail-soft——丢该属性/回退默认，卡片必须照常渲染；
    // applyStyle 自此不再因任何样式问题返回 false（返回值保留，供调用方兼容）。
    for (var i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) === -1) {
        recordUnknown(ctx, '未知样式属性已丢弃：' + keys[i]);
      }
    }
    if (style.accent !== undefined) {
      if (ACCENTS.indexOf(style.accent) === -1) { recordUnknown(ctx, '样式值非法已丢弃：accent=' + style.accent); }
      else { el.classList.add('card-v2-accent-' + style.accent); }
    }
    if (style.tone !== undefined) {
      if (ACCENTS.indexOf(style.tone) === -1) { recordUnknown(ctx, '样式值非法已丢弃：tone=' + style.tone); }
      else { el.classList.add('card-v2-accent-' + style.tone); }
    }
    if (style.fontSizePx !== undefined) {
      if (!inRange(style.fontSizePx, 10, 72)) { recordUnknown(ctx, '样式值非法已丢弃：fontSizePx=' + style.fontSizePx); }
      else { el.style.fontSize = style.fontSizePx + 'px'; }
    }
    if (style.radiusPx !== undefined) {
      if (!inRange(style.radiusPx, 0, 32)) { recordUnknown(ctx, '样式值非法已丢弃：radiusPx=' + style.radiusPx); }
      else { el.style.borderRadius = style.radiusPx + 'px'; }
    }
    if (style.gapPx !== undefined) {
      if (!inRange(style.gapPx, 0, 48)) { recordUnknown(ctx, '样式值非法已丢弃：gapPx=' + style.gapPx); }
      else { el.style.gap = style.gapPx + 'px'; }
    }
    if (style.opacity !== undefined) {
      if (!inRange(style.opacity, 0, 1)) { recordUnknown(ctx, '样式值非法已丢弃：opacity=' + style.opacity); }
      else { el.style.opacity = String(style.opacity); }
    }
    if (style.lineHeight !== undefined) {
      if (!inRange(style.lineHeight, 1, 2)) { recordUnknown(ctx, '样式值非法已丢弃：lineHeight=' + style.lineHeight); }
      else { el.style.lineHeight = String(style.lineHeight); }
    }
    if (style.letterSpacingEm !== undefined) {
      if (!inRange(style.letterSpacingEm, -0.05, 0.2)) { recordUnknown(ctx, '样式值非法已丢弃：letterSpacingEm=' + style.letterSpacingEm); }
      else { el.style.letterSpacing = style.letterSpacingEm + 'em'; }
    }
    if (style.color !== undefined) {
      if (!isValidHexColor(style.color)) { recordUnknown(ctx, '样式值非法已丢弃：color=' + style.color); }
      else { el.style.color = style.color; }
    }
    if (style.backgroundColor !== undefined) {
      if (!isValidHexColor(style.backgroundColor)) { recordUnknown(ctx, '样式值非法已丢弃：backgroundColor=' + style.backgroundColor); }
      else { el.style.backgroundColor = style.backgroundColor; }
    }
    if (style.theme !== undefined) {
      if (style.theme !== 'light' && style.theme !== 'dark' && style.theme !== 'auto') { recordUnknown(ctx, '样式值非法已丢弃：theme=' + style.theme); }
      // 合法 theme 不在此处应用（卡片 data-theme 由 card.theme 决定），只做校验。
    }
    if (style.density !== undefined) {
      if (style.density !== 'fine' && style.density !== 'coarse') { recordUnknown(ctx, '样式值非法已丢弃：density=' + style.density); }
      else { el.classList.add('card-v2-density-' + style.density); }
    }
    return true;
  }
  // [结束] 函数 applyStyle

  // [开始] 函数 checkTextBudget（文本预算检查，超限拒绝不截断）
  function checkTextBudget(text, ctx, label) {
    if (typeof text === 'string' && text.length > 2000) {
      recordUnknown(ctx, label + ' 文本超限：' + text.length + ' 字符');
      return false;
    }
    return true;
  }
  // [结束] 函数 checkTextBudget

  // [开始] 函数 renderInlines（渲染内联片段，只用 textContent 转义）
  function renderInlines(inlines, ctx) {
    var frag = document.createDocumentFragment();
    if (!Array.isArray(inlines)) { return frag; }
    inlines.forEach(function (item) {
      if (typeof item === 'string') {
        frag.appendChild(document.createTextNode(item));
        return;
      }
      if (!isPlainObject(item)) { recordUnknown(ctx, '未知内联片段'); return; }
      var text = item.text !== undefined ? String(item.text) : '';
      if (!checkTextBudget(text, ctx, '内联')) { return; }
      var el = null;
      if (item.type === 'text') { frag.appendChild(document.createTextNode(text)); return; }
      if (item.type === 'emphasis') { el = makeEl('em', '', text); }
      else if (item.type === 'strong') { el = makeEl('strong', '', text); }
      else if (item.type === 'strike') { el = makeEl('s', '', text); }
      else if (item.type === 'code') { el = makeEl('code', '', text); }
      else if (item.type === 'link') {
        if (!isValidHttpUrl(item.url)) { recordUnknown(ctx, '内联链接不合法，已拒绝'); return; }
        el = makeEl('a', 'card-v2-link', text);
        el.href = item.url;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
      } else { recordUnknown(ctx, '未知内联类型：' + item.type); return; }
      frag.appendChild(el);
    });
    return frag;
  }
  // [结束] 函数 renderInlines

  // [开始] 函数 renderTextContent（渲染文本块，支持 text 或 inlines）
  function renderTextContent(node, ctx) {
    var el = makeEl('p', 'card-v2-text');
    if (Array.isArray(node.inlines)) { el.appendChild(renderInlines(node.inlines, ctx)); return el; }
    var text = node.text !== undefined ? String(node.text) : '';
    if (!checkTextBudget(text, ctx, '文本块')) { return null; }
    el.textContent = text;
    return el;
  }
  // [结束] 函数 renderTextContent

  // [开始] 函数 dispatchBridgeAction（派发桥动作事件，同一动作单次点击只调度一次）
  function dispatchBridgeAction(action, ctx) {
    if (ctx.dispatched.has(action.id)) { return; }
    ctx.dispatched.add(action.id);
    var eventName = '';
    if (action.action === 'chat.composer.fill') { eventName = 'card-v2:composer-fill'; }
    else if (action.action === 'web.open') { eventName = 'card-v2:web-open'; }
    else if (action.action === 'connector.navigate') { eventName = 'card-v2:connector-navigate'; }
    else { recordUnknown(ctx, '未知桥动作：' + action.action); ctx.dispatched.delete(action.id); return; }
    var event = new CustomEvent(eventName, { detail: { actionId: action.id, action: action.action, payload: action.payload || {} }, cancelable: true });
    var notCancelled = document.dispatchEvent(event);
    if (action.action === 'web.open' && notCancelled) {
      var url = action.payload && action.payload.url;
      if (isValidHttpUrl(url)) { window.open(url, '_blank', 'noopener,noreferrer'); }
    }
    ctx.dispatched.delete(action.id);
  }
  // [结束] 函数 dispatchBridgeAction

  // [开始] 函数 validateAction（校验单个动作描述符）
  function validateAction(action, ctx) {
    if (!isPlainObject(action)) { recordUnknown(ctx, '动作不是对象'); return false; }
    if (!action.id || typeof action.id !== 'string') { recordUnknown(ctx, '动作缺少 id'); return false; }
    if (ctx.actionIds.has(action.id)) { recordUnknown(ctx, '重复动作 id：' + action.id); return false; }
    if (ACTION_NAMES.indexOf(action.action) === -1) { recordUnknown(ctx, '未知动作：' + action.action); return false; }
    if (action.variant !== undefined && action.variant !== 'primary' && action.variant !== 'secondary') { recordUnknown(ctx, '未知 variant：' + action.variant); return false; }
    if (action.color !== undefined && ACTION_COLORS.indexOf(action.color) === -1) { recordUnknown(ctx, '动作 color 只允许 sky/red'); return false; }
    if (action.action === 'chat.composer.fill') {
      var text = action.payload && action.payload.text;
      if (typeof text !== 'string' || text.length > 16000) { recordUnknown(ctx, 'composer.fill 文本超限或缺失'); return false; }
    }
    if (action.action === 'web.open') {
      var url = action.payload && action.payload.url;
      if (!isValidHttpUrl(url)) { recordUnknown(ctx, 'web.open 链接不合法'); return false; }
    }
    if (action.action === 'connector.navigate') {
      if (!action.payload || !action.payload.connectorId) { recordUnknown(ctx, 'connector.navigate 缺少 connectorId'); return false; }
    }
    return true;
  }
  // [结束] 函数 validateAction

  // [开始] 函数 buildActionMap（建立动作注册表，超限拒绝）
  function buildActionMap(actions, ctx) {
    if (!Array.isArray(actions)) { return; }
    if (actions.length > MAX_ACTIONS) { recordUnknown(ctx, '动作数超限：' + actions.length); return; }
    actions.forEach(function (action) {
      if (!validateAction(action, ctx)) { return; }
      ctx.actionIds.add(action.id);
      ctx.actionMap.set(action.id, action);
    });
  }
  // [结束] 函数 buildActionMap

  // [开始] 函数 renderActions（渲染动作按钮，三动作 + 三挂载点）
  function renderActions(actions, mount, ctx) {
    var list = actions;
    if (!Array.isArray(list)) { list = []; }
    var wrap = makeEl('div', 'card-v2-actions');
    wrap.setAttribute('data-mount', mount || 'footer');
    list.forEach(function (action) {
      var registered = ctx.actionMap.get(action.id);
      if (!registered) { recordUnknown(ctx, '孤立 actionRef：' + action.id); return; }
      var btn = makeEl('button', 'card-v2-action', registered.label || '');
      btn.type = 'button';
      if (registered.variant === 'primary') { btn.classList.add('is-primary'); }
      if (registered.color === 'red') { btn.classList.add('is-red'); }
      if (mount === 'icon') {
        btn.classList.add('card-v2-action-icon');
        btn.setAttribute('aria-label', registered.label || registered.id);
      }
      btn.addEventListener('click', function () { dispatchBridgeAction(registered, ctx); });
      wrap.appendChild(btn);
    });
    return wrap;
  }
  // [结束] 函数 renderActions

  // [开始] 函数 renderActionRefs（按引用渲染块内动作）
  function renderActionRefs(node, ctx) {
    if (!Array.isArray(node.actionRefs) || node.actionRefs.length === 0) { return null; }
    var actions = [];
    node.actionRefs.forEach(function (id) {
      var action = ctx.actionMap.get(id);
      if (!action) { recordUnknown(ctx, '孤立 actionRef：' + id); return; }
      actions.push(action);
    });
    if (actions.length === 0) { return null; }
    return renderActions(actions, 'inline', ctx);
  }
  // [结束] 函数 renderActionRefs

  // [开始] 函数 markFeedbackPending（标记反馈待接线）
  function markFeedbackPending(ctx) {
    if (ctx.feedbackNoteEl) {
      ctx.feedbackNoteEl.textContent = '反馈接口待接线';
      ctx.feedbackNoteEl.hidden = false;
    }
  }
  // [结束] 函数 markFeedbackPending

  // [开始] 函数 postFeedback（提交反馈，失败时显示待接线）
  async function postFeedback(kind, extra, ctx, button) {
    var body = { cardId: ctx.cardId, version: ctx.version, kind: kind };
    if (extra) {
      if (extra.suggestions) { body.suggestions = extra.suggestions; }
      if (extra.type) { body.type = extra.type; }
    }
    // 即时视觉反馈：点击后立刻显示“发送中…”并禁用，避免静默与重复点击；结果分支随后改写文案。
    if (button) { button.textContent = '发送中…'; button.disabled = true; }
    var result = await apiPost(FEEDBACK_URL, body);
    if (result === null) {
      if (button) { button.textContent = '待接线'; button.disabled = true; }
      markFeedbackPending(ctx);
      return false;
    }
    if (button) { button.textContent = '已反馈'; button.disabled = true; }
    return true;
  }
  // [结束] 函数 postFeedback

  // [开始] 函数 renderFeedback（渲染四类反馈按钮）
  function renderFeedback(card, ctx) {
    var wrap = makeEl('div', 'card-v2-feedback');
    var note = makeEl('p', 'card-v2-feedback-note', '');
    note.hidden = true;
    ctx.feedbackNoteEl = note;
    var labels = { useful: '有用', not_interested: '不感兴趣', adjust: '调整', report: '反馈问题' };
    FEEDBACK_KINDS.forEach(function (kind) {
      var btn = makeEl('button', 'card-v2-feedback-btn', labels[kind]);
      btn.type = 'button';
      btn.setAttribute('data-feedback', kind);
      if (kind === 'useful' || kind === 'not_interested') {
        btn.addEventListener('click', function () { postFeedback(kind, null, ctx, btn); });
      } else if (kind === 'adjust') {
        btn.addEventListener('click', function () {
          var options = makeEl('div', 'card-v2-actions');
          ['keep_following', 'show_first'].forEach(function (choice) {
            var opt = makeEl('button', 'card-v2-feedback-btn', choice === 'keep_following' ? '继续跟进' : '优先展示');
            opt.type = 'button';
            opt.addEventListener('click', function () { postFeedback('adjust', { suggestions: choice }, ctx, btn); });
            options.appendChild(opt);
          });
          wrap.appendChild(options);
        });
      } else if (kind === 'report') {
        btn.addEventListener('click', function () {
          var options = makeEl('div', 'card-v2-actions');
          ['inaccurate', 'duplicate'].forEach(function (choice) {
            var opt = makeEl('button', 'card-v2-feedback-btn', choice === 'inaccurate' ? '内容不准确' : '内容重复');
            opt.type = 'button';
            opt.addEventListener('click', function () { postFeedback('report', { type: choice }, ctx, btn); });
            options.appendChild(opt);
          });
          wrap.appendChild(options);
        });
      }
      wrap.appendChild(btn);
    });
    wrap.appendChild(note);
    return wrap;
  }
  // [结束] 函数 renderFeedback

  // [开始] 函数 resolveSlots（解析槽位，宿主注入优先于默认）
  function resolveSlots(card, hostSlots) {
    var declared = (card && isPlainObject(card.slots)) ? card.slots : {};
    var declaredActions = declared.actions && declared.actions.defaultValue !== undefined ? declared.actions.defaultValue : [];
    var declaredUpdatedAt = declared.updatedAt && declared.updatedAt.defaultValue !== undefined ? declared.updatedAt.defaultValue : null;
    var actions;
    var updatedAt;
    if (hostSlots && isPlainObject(hostSlots) && Object.prototype.hasOwnProperty.call(hostSlots, 'actions')) {
      actions = hostSlots.actions;
    } else {
      actions = declaredActions;
    }
    if (hostSlots && isPlainObject(hostSlots) && Object.prototype.hasOwnProperty.call(hostSlots, 'updatedAt')) {
      updatedAt = hostSlots.updatedAt;
    } else {
      updatedAt = declaredUpdatedAt;
    }
    return { actions: actions, updatedAt: updatedAt };
  }
  // [结束] 函数 resolveSlots

  // [开始] 函数 renderUpdatedAt（渲染更新时间标签，非法置空并记 unknown）
  // 契约 CARD-SCHEMA §七：updatedAt 的值是 null 或 {timestamp, label} 对象；
  // 字符串 ISO 时间也接受（兼容旧写法）。label 优先作为显示文本，否则格式化时间。
  function renderUpdatedAt(value, ctx) {
    if (value === null || value === undefined) { return null; }
    var timestamp = null;
    var label = null;
    if (typeof value === 'string') { timestamp = value; }
    else if (isPlainObject(value)) { timestamp = value.timestamp; label = value.label; }
    if (!isValidIsoWithZone(timestamp)) {
      recordUnknown(ctx, 'updatedAt 非法时间戳，已置空');
      return null;
    }
    var time = makeEl('time', 'card-v2-updated');
    time.setAttribute('datetime', timestamp);
    time.textContent = (typeof label === 'string' && label) ? label : new Date(timestamp).toLocaleString('zh-CN');
    return time;
  }
  // [结束] 函数 renderUpdatedAt

  // [开始] 函数 renderLeafBlock（渲染叶子块）
  function renderLeafBlock(node, ctx) {
    var type = node.type;
    var el = null;
    if (type === 'text') { return renderTextContent(node, ctx); }
    if (type === 'checklist') {
      if (!Array.isArray(node.items)) { return null; }
      el = makeEl('ul', 'card-v2-checklist');
      node.items.forEach(function (item) {
        var li = makeEl('li', '', (item.done ? '✓ ' : '○ ') + (item.text || ''));
        el.appendChild(li);
      });
      return el;
    }
    if (type === 'callout') {
      if (!checkTextBudget(node.text, ctx, '提示块')) { return null; }
      el = makeEl('div', 'card-v2-callout', node.text || '');
      if (node.tone && ACCENTS.indexOf(node.tone) !== -1) { el.classList.add('card-v2-accent-' + node.tone); }
      return el;
    }
    if (type === 'list') {
      if (!Array.isArray(node.items)) { return null; }
      if (node.items.length > 12) { recordUnknown(ctx, '列表超限：' + node.items.length); return null; }
      el = makeEl('ul', 'card-v2-list');
      node.items.forEach(function (item) {
        var li = makeEl('li', '', typeof item === 'string' ? item : (item && item.text ? String(item.text) : ''));
        el.appendChild(li);
      });
      return el;
    }
    if (type === 'kv') {
      if (!Array.isArray(node.items)) { return null; }
      if (node.items.length > 16) { recordUnknown(ctx, '键值对超限：' + node.items.length); return null; }
      el = makeEl('dl', 'card-v2-kv');
      node.items.forEach(function (item) {
        el.appendChild(makeEl('dt', '', item.k || ''));
        el.appendChild(makeEl('dd', '', item.v !== undefined ? String(item.v) : ''));
      });
      return el;
    }
    if (type === 'quote') {
      if (!checkTextBudget(node.text, ctx, '引用块')) { return null; }
      el = makeEl('blockquote', 'card-v2-quote', node.text || '');
      if (node.cite) { el.appendChild(makeEl('cite', '', '——' + node.cite)); }
      return el;
    }
    if (type === 'timeline') {
      if (node.at !== undefined && node.time !== undefined) { recordUnknown(ctx, '时间线冲突字段 at/time，已整体拒绝'); return null; }
      if (!Array.isArray(node.items)) { return null; }
      if (node.items.length > 24) { recordUnknown(ctx, '时间线超限：' + node.items.length); return null; }
      el = makeEl('ul', 'card-v2-timeline');
      node.items.forEach(function (item) {
        var li = makeEl('li', '');
        var at = item.displayTime || item.at || item.time || '';
        if (at) { li.appendChild(makeEl('time', '', at)); }
        li.appendChild(document.createTextNode(item.text || ''));
        el.appendChild(li);
      });
      return el;
    }
    if (type === 'table') {
      if (!Array.isArray(node.columns) || !Array.isArray(node.rows)) { return null; }
      if (node.columns.length > 8 || node.rows.length > 40) { recordUnknown(ctx, '表格超限'); return null; }
      el = makeEl('table', 'card-v2-table');
      var head = makeEl('tr', '');
      node.columns.forEach(function (col) { head.appendChild(makeEl('th', '', typeof col === 'string' ? col : (col.label || col.key || ''))); });
      var thead = document.createElement('thead');
      thead.appendChild(head);
      el.appendChild(thead);
      var tbody = document.createElement('tbody');
      node.rows.forEach(function (row) {
        var tr = makeEl('tr', '');
        node.columns.forEach(function (col) {
          var key = typeof col === 'string' ? col : (col.key || col.label || '');
          var value = Array.isArray(row) ? '' : (row[key] !== undefined ? String(row[key]) : '');
          if (Array.isArray(row)) { value = ''; }
          tr.appendChild(makeEl('td', '', value));
        });
        if (Array.isArray(row)) {
          tr.replaceChildren();
          row.forEach(function (cell) { tr.appendChild(makeEl('td', '', cell !== undefined ? String(cell) : '')); });
        }
        tbody.appendChild(tr);
      });
      el.appendChild(tbody);
      return el;
    }
    if (type === 'progress') {
      var total = Number(node.total) || 0;
      var current = Number(node.current) || 0;
      var ratio = total > 0 ? Math.max(0, Math.min(1, current / total)) : 0;
      el = makeEl('div', 'card-v2-progress');
      el.appendChild(makeEl('div', '', (node.label || '') + ' ' + current + '/' + total + (node.unit ? node.unit : '')));
      var track = makeEl('div', 'card-v2-progress-track');
      var fill = makeEl('div', 'card-v2-progress-fill');
      fill.style.width = Math.round(ratio * 100) + '%';
      track.appendChild(fill);
      el.appendChild(track);
      return el;
    }
    if (type === 'image') {
      if (!isValidHttpUrl(node.src) || node.src.indexOf('https://') !== 0) { recordUnknown(ctx, '图片仅允许已批准 HTTPS 来源，已拒绝'); return null; }
      el = document.createElement('img');
      el.className = 'card-v2-image';
      el.src = node.src;
      el.alt = node.alt || '';
      return el;
    }
    if (type === 'link') {
      if (!isValidHttpUrl(node.url)) { recordUnknown(ctx, '链接不合法，已拒绝'); return null; }
      el = makeEl('a', 'card-v2-link', node.label || node.url);
      el.href = node.url;
      el.target = '_blank';
      el.rel = 'noopener noreferrer';
      return el;
    }
    if (type === 'divider') { return makeEl('hr', 'card-v2-divider'); }
    if (type === 'spacer') {
      el = makeEl('div', '');
      var size = inRange(node.size, 0, 48) ? node.size : 12;
      el.style.height = size + 'px';
      return el;
    }
    if (type === 'badge' || type === 'chip') {
      el = makeEl('span', 'card-v2-badge', node.text || '');
      if (node.tone && ACCENTS.indexOf(node.tone) !== -1) { el.classList.add('card-v2-accent-' + node.tone); }
      return el;
    }
    if (type === 'icon') {
      el = makeEl('span', 'card-v2-badge', node.label || node.name || '');
      el.setAttribute('aria-label', node.label || node.name || '');
      return el;
    }
    return null;
  }
  // [结束] 函数 renderLeafBlock

  // [开始] 函数 renderSparkline（渲染迷你折线，用 div 竖条，禁止 SVG）
  function renderSparkline(node, ctx) {
    var series = Array.isArray(node.series) ? node.series : (Array.isArray(node.data) ? node.data : []);
    if (series.length > MAX_CHART_POINTS) { recordUnknown(ctx, '图表数据点超限：' + series.length); return null; }
    var values = series.map(function (item) { return typeof item === 'number' ? item : (item && typeof item.value === 'number' ? item.value : 0); });
    var max = values.length ? Math.max.apply(null, values) : 0;
    var min = values.length ? Math.min.apply(null, values) : 0;
    var range = max - min;
    var wrap = makeEl('div', 'card-v2-sparkline');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', '趋势图');
    values.forEach(function (value) {
      var bar = makeEl('div', 'card-v2-spark-bar');
      var height = range > 0 ? Math.round(((value - min) / range) * 100) : 50;
      bar.style.height = Math.max(4, height) + '%';
      wrap.appendChild(bar);
    });
    return wrap;
  }
  // [结束] 函数 renderSparkline

  // [开始] 函数 renderCompositeBlock（渲染复合块）
  function renderCompositeBlock(node, ctx) {
    var type = node.type;
    var el = null;
    if (type === 'chart') {
      if (node.kind === 'sparkline') { return renderSparkline(node, ctx); }
      recordUnknown(ctx, '未知图表类型：' + node.kind);
      return null;
    }
    if (type === 'statTile') {
      el = makeEl('div', 'card-v2-stat-tile');
      el.appendChild(makeEl('div', 'card-v2-stat-label', node.label || ''));
      el.appendChild(makeEl('div', 'card-v2-stat-value', node.value !== undefined ? String(node.value) : ''));
      if (node.delta !== undefined) { el.appendChild(makeEl('div', 'card-v2-stat-delta', String(node.delta))); }
      if (node.tone && ACCENTS.indexOf(node.tone) !== -1) { el.classList.add('card-v2-accent-' + node.tone); }
      if (node.miniBar) {
        var barWrap = makeEl('div', 'card-v2-sparkline');
        var ratio = inRange(node.miniBar, 0, 1) ? node.miniBar : 0;
        var bar = makeEl('div', 'card-v2-spark-bar');
        bar.style.height = Math.max(4, Math.round(ratio * 100)) + '%';
        barWrap.appendChild(bar);
        el.appendChild(barWrap);
      }
      var refs = renderActionRefs(node, ctx);
      if (refs) { el.appendChild(refs); }
      return el;
    }
    if (type === 'newsRow') {
      el = makeEl('article', 'card-v2-news-row');
      if (node.badge) { el.appendChild(makeEl('span', 'card-v2-badge', node.badge)); }
      el.appendChild(makeEl('div', 'card-v2-news-title', node.title || ''));
      if (node.description) { el.appendChild(makeEl('div', 'card-v2-news-desc', node.description)); }
      var meta = [];
      if (node.source) { meta.push(node.source); }
      if (node.date) { meta.push(node.date); }
      if (meta.length) { el.appendChild(makeEl('div', 'card-v2-news-meta', meta.join(' · '))); }
      var newsRefs = renderActionRefs(node, ctx);
      if (newsRefs) { el.appendChild(newsRefs); }
      return el;
    }
    if (type === 'stageBadge') {
      el = makeEl('div', 'card-v2-stage-badge');
      el.appendChild(makeEl('span', 'card-v2-badge', node.number !== undefined ? String(node.number) : ''));
      el.appendChild(makeEl('span', '', node.label || ''));
      if (node.state) { el.appendChild(makeEl('span', 'card-v2-badge', node.state)); }
      return el;
    }
    if (type === 'dotStreak') {
      el = makeEl('div', 'card-v2-dot-streak');
      var days = Array.isArray(node.days) ? node.days : [];
      days.forEach(function (day) {
        var dot = makeEl('span', 'card-v2-dot');
        dot.title = day.date || '';
        if (day.state === 'done') { dot.classList.add('is-done'); }
        if (day.state === 'missed') { dot.classList.add('is-missed'); }
        el.appendChild(dot);
      });
      return el;
    }
    if (type === 'eventRow') {
      el = makeEl('div', 'card-v2-event-row');
      var at = node.displayTime || node.at || '';
      if (at) { el.appendChild(makeEl('time', '', at)); }
      el.appendChild(makeEl('span', '', node.title || ''));
      if (node.place) { el.appendChild(makeEl('span', 'card-v2-news-meta', node.place)); }
      if (node.tone && ACCENTS.indexOf(node.tone) !== -1) { el.classList.add('card-v2-accent-' + node.tone); }
      var eventRefs = renderActionRefs(node, ctx);
      if (eventRefs) { el.appendChild(eventRefs); }
      return el;
    }
    if (type === 'progressGroup') {
      el = makeEl('div', 'card-v2-body');
      var items = Array.isArray(node.items) ? node.items : [];
      items.forEach(function (item) {
        var ratio = item.ratio !== undefined ? item.ratio : 0;
        var prog = renderLeafBlock({ type: 'progress', label: item.label || '', current: item.value !== undefined ? item.value : Math.round(ratio * 100), total: 100 }, ctx);
        if (prog) { el.appendChild(prog); }
      });
      return el;
    }
    if (type === 'expandable') {
      el = document.createElement('details');
      el.className = 'card-v2-expandable';
      if (node.initialExpanded === true) { el.open = true; }
      var summary = makeEl('summary', '', node.summary || '展开');
      el.appendChild(summary);
      var children = Array.isArray(node.children) ? node.children : [];
      children.forEach(function (child, index) {
        var childEl = renderNode(child, ctx, 1);
        if (childEl) { el.appendChild(childEl); }
      });
      return el;
    }
    return null;
  }
  // [结束] 函数 renderCompositeBlock

  // [开始] 函数 renderBlock（渲染块，叶子与复合分发）
  function renderBlock(node, ctx) {
    if (!isPlainObject(node) || typeof node.type !== 'string') {
      recordUnknown(ctx, '块缺少类型');
      return null;
    }
    var el = null;
    if (LEAF_TYPES.indexOf(node.type) !== -1) { el = renderLeafBlock(node, ctx); }
    else if (COMPOSITE_TYPES.indexOf(node.type) !== -1) { el = renderCompositeBlock(node, ctx); }
    else {
      ctx.unknownBlocks.push(node.type);
      recordUnknown(ctx, '未知块类型：' + node.type);
      el = makeEl('div', 'card-v2-unknown', '未知块：' + node.type);
      return el;
    }
    if (el === null) { return null; }
    if (!applyStyle(node, el, ctx)) { return null; }
    var refs = renderActionRefs(node, ctx);
    if (refs && node.type !== 'statTile' && node.type !== 'newsRow' && node.type !== 'eventRow') { el.appendChild(refs); }
    return el;
  }
  // [结束] 函数 renderBlock

  // [开始] 函数 renderContainer（渲染容器，row/col/grid 嵌套）
  function renderContainer(node, ctx, depth) {
    if (!isPlainObject(node)) { return null; }
    if (node.layout !== 'row' && node.layout !== 'col' && node.layout !== 'grid') {
      recordUnknown(ctx, '未知容器布局：' + node.layout);
      return null;
    }
    var el = makeEl('div', 'card-v2-container-' + node.layout);
    if (node.layout === 'grid' && Array.isArray(node.tracks)) {
      if (node.tracks.length > 8) { recordUnknown(ctx, '轨道数超限：' + node.tracks.length); return null; }
      var parts = [];
      var valid = true;
      node.tracks.forEach(function (track) {
        if (!isPlainObject(track)) { valid = false; return; }
        if (track.unit === 'auto') { parts.push('auto'); }
        else if (track.unit === 'fr' && inRange(track.value, 1, 12)) { parts.push(track.value + 'fr'); }
        else { valid = false; }
      });
      if (!valid) { recordUnknown(ctx, '轨道结构不合法，已整体拒绝'); return null; }
      el.style.gridTemplateColumns = parts.join(' ');
    }
    if (node.gap !== undefined) {
      if (typeof node.gap === 'number' && inRange(node.gap, 0, 48)) { el.style.gap = node.gap + 'px'; }
      else if (typeof node.gap === 'string') { recordUnknown(ctx, '容器 gap 只接受字段化数值'); return null; }
    }
    if (node.align) { el.style.alignItems = String(node.align); }
    if (!applyStyle(node, el, ctx)) { return null; }
    var children = Array.isArray(node.children) ? node.children : [];
    children.forEach(function (child) {
      var childEl = renderNode(child, ctx, depth + 1);
      if (childEl) { el.appendChild(childEl); }
    });
    if (node.divider) { el.appendChild(makeEl('hr', 'card-v2-divider')); }
    return el;
  }
  // [结束] 函数 renderContainer

  // [开始] 函数 renderNode（渲染单个节点，含深度与总数守卫）
  function renderNode(node, ctx, depth) {
    if (depth === undefined) { depth = 0; }
    if (depth > MAX_DEPTH) { recordUnknown(ctx, '嵌套深度超限'); return null; }
    ctx.nodeCount += 1;
    if (ctx.nodeCount > MAX_NODES) { recordUnknown(ctx, '总节点数超限'); return null; }
    if (!isPlainObject(node)) { recordUnknown(ctx, '节点不是对象'); return null; }
    if (node.type === 'container') { return renderContainer(node, ctx, depth); }
    return renderBlock(node, ctx);
  }
  // [结束] 函数 renderNode

  // [开始] 函数 applySurface（应用 surface 变体与渐变）
  function applySurface(card, el, ctx) {
    var surface = isPlainObject(card.surface) ? card.surface : {};
    if (surface.variant === 'gradient') {
      var colors = Array.isArray(surface.colors) ? surface.colors : [];
      if (colors.length !== 2 || !isValidHexColor(colors[0]) || !isValidHexColor(colors[1])) {
        recordUnknown(ctx, '渐变仅允许两个受控颜色');
        return;
      }
      var angle = surface.angle !== undefined ? surface.angle : 135;
      if (!inRange(angle, 0, 360)) { recordUnknown(ctx, '渐变角度超限'); return; }
      el.classList.add('card-v2-surface-gradient');
      el.style.setProperty('--card-v2-gradient-from', colors[0]);
      el.style.setProperty('--card-v2-gradient-to', colors[1]);
      el.style.setProperty('--card-v2-gradient-angle', angle + 'deg');
    }
    if (surface.variant === 'bleed') { el.style.borderRadius = '0px'; }
  }
  // [结束] 函数 applySurface

  // [开始] 函数 validateCardStructure（结构预校验，fail-closed：任一未知即整卡拒绝）
  // 任务 #6（P1-2）：未知块类型 / 未知动作名 / 未知容器布局 / 未知槽位 / 未知挂载点 /
  // 孤立 actionRef / 章节结构不合法 → 整卡拒绝 + unknown 记录（不再占位或静默跳过）。
  // 校验顺序在样式之前（rev3：先结构/块/动作，后样式）。动作描述符的其它缺陷
  // （variant/color/payload）仍由 buildActionMap 按单个动作跳过，不整卡拒绝。
  function validateCardStructure(card, hostSlots, ctx) {
    var declaredSlots = isPlainObject(card.slots) ? Object.keys(card.slots) : [];
    for (var s = 0; s < declaredSlots.length; s++) {
      if (SLOT_KEYS.indexOf(declaredSlots[s]) === -1) { recordUnknown(ctx, '未知槽位：' + declaredSlots[s]); return false; }
    }
    if (hostSlots && isPlainObject(hostSlots)) {
      var hostKeys = Object.keys(hostSlots);
      for (var h = 0; h < hostKeys.length; h++) {
        if (SLOT_KEYS.indexOf(hostKeys[h]) === -1) { recordUnknown(ctx, '未知槽位：' + hostKeys[h]); return false; }
      }
    }
    var actionIds = {};
    if (Array.isArray(card.actions)) {
      for (var a = 0; a < card.actions.length; a++) {
        var act = card.actions[a];
        if (!isPlainObject(act) || typeof act.id !== 'string') { recordUnknown(ctx, '动作缺少 id'); return false; }
        if (ACTION_NAMES.indexOf(act.action) === -1) { recordUnknown(ctx, '未知动作：' + act.action); return false; }
        if (act.mount !== undefined && MOUNTS.indexOf(act.mount) === -1) { recordUnknown(ctx, '未知挂载点：' + act.mount); return false; }
        actionIds[act.id] = true;
      }
    }
    var sections = Array.isArray(card.sections) ? card.sections : (Array.isArray(card.blocks) ? [{ role: 'body', children: card.blocks }] : []);
    for (var i = 0; i < sections.length; i++) {
      var section = sections[i];
      if (!isPlainObject(section) || !Array.isArray(section.children)) { recordUnknown(ctx, '章节结构不合法'); return false; }
      for (var j = 0; j < section.children.length; j++) {
        if (!validateNodeStructure(section.children[j], actionIds, ctx, 0)) { return false; }
      }
    }
    return true;
  }
  // [结束] 函数 validateCardStructure

  // [开始] 函数 validateNodeStructure（递归核对单个节点）
  function validateNodeStructure(node, actionIds, ctx, depth) {
    if (!isPlainObject(node) || typeof node.type !== 'string') { recordUnknown(ctx, '块缺少类型'); return false; }
    if (depth > MAX_DEPTH) { recordUnknown(ctx, '嵌套深度超限'); return false; }
    if (node.type === 'container') {
      if (node.layout !== 'row' && node.layout !== 'col' && node.layout !== 'grid') { recordUnknown(ctx, '未知容器布局：' + node.layout); return false; }
      if (node.children !== undefined && !Array.isArray(node.children)) { recordUnknown(ctx, '容器 children 不是数组'); return false; }
      var kids = Array.isArray(node.children) ? node.children : [];
      for (var i = 0; i < kids.length; i++) {
        if (!validateNodeStructure(kids[i], actionIds, ctx, depth + 1)) { return false; }
      }
      return true;
    }
    if (LEAF_TYPES.indexOf(node.type) === -1 && COMPOSITE_TYPES.indexOf(node.type) === -1) {
      recordUnknown(ctx, '未知块类型：' + node.type);
      return false;
    }
    if (Array.isArray(node.actionRefs)) {
      for (var k = 0; k < node.actionRefs.length; k++) {
        if (typeof node.actionRefs[k] !== 'string' || !actionIds[node.actionRefs[k]]) { recordUnknown(ctx, '孤立 actionRef：' + node.actionRefs[k]); return false; }
      }
    }
    if (node.type === 'expandable' && node.children !== undefined && !Array.isArray(node.children)) { recordUnknown(ctx, '容器 children 不是数组'); return false; }
    if (node.type === 'expandable' && Array.isArray(node.children)) {
      for (var m = 0; m < node.children.length; m++) {
        if (!validateNodeStructure(node.children[m], actionIds, ctx, depth + 1)) { return false; }
      }
    }
    return true;
  }
  // [结束] 函数 validateNodeStructure

  // [开始] 函数 renderCard（渲染整卡，输入 JSON 输出 DOM）
  function renderCard(card, hostSlots) {
    ensureStyle();
    var fallback = makeEl('article', 'card-v2');
    fallback.setAttribute('data-theme', 'light');
    if (!isPlainObject(card)) {
      fallback.appendChild(makeEl('div', 'card-v2-unknown', '未知块：卡片不是对象'));
      fallback.unknown = ['卡片不是对象'];
      fallback.unknownBlocks = [];
      return fallback;
    }
    var jsonSize = 0;
    try { jsonSize = JSON.stringify(card).length; } catch (e) { jsonSize = MAX_JSON_BYTES + 1; }
    var ctx = createContext(card);
    if (jsonSize > MAX_JSON_BYTES) {
      recordUnknown(ctx, '整卡 JSON 超限');
      fallback.appendChild(makeEl('div', 'card-v2-unknown', '卡片数据超限'));
      fallback.unknown = ctx.unknown;
      fallback.unknownBlocks = ctx.unknownBlocks;
      return fallback;
    }
    if (card.object !== 'card' || card.schemaVersion !== VERSION) {
      recordUnknown(ctx, '信封不符：object/schemaVersion');
    }
    if (card.manifestVersion !== undefined && card.manifestVersion !== MANIFEST_VERSION) {
      recordUnknown(ctx, 'manifestVersion 不符');
    }
    // CARD-SCHEMA rev3 校验顺序：先结构/块/动作（fail-closed）→ 后样式（fail-soft）。
    // 结构 fail-closed：sections 存在但不是数组 → 整卡拒绝（与非对象/超限同一 fallback）。
    if (card.sections !== undefined && !Array.isArray(card.sections) && !Array.isArray(card.blocks)) {
      recordUnknown(ctx, '章节结构不合法：sections 不是数组');
      fallback.appendChild(makeEl('div', 'card-v2-unknown', '卡片结构不合法'));
      fallback.unknown = ctx.unknown;
      fallback.unknownBlocks = ctx.unknownBlocks;
      return fallback;
    }
    // 任务 #6（P1-2）：结构预校验——未知块/动作/容器/槽位/挂载点/孤立引用任一出现即整卡拒绝。
    if (!validateCardStructure(card, hostSlots, ctx)) {
      fallback.appendChild(makeEl('div', 'card-v2-unknown', '卡片结构不合法：' + (ctx.unknown[ctx.unknown.length - 1] || '')));
      fallback.unknown = ctx.unknown;
      fallback.unknownBlocks = ctx.unknownBlocks;
      return fallback;
    }
    buildActionMap(card.actions, ctx);
    if (card.theme !== undefined && card.theme !== 'dark' && card.theme !== 'light') { recordUnknown(ctx, '未知 theme，已回退 light：' + card.theme); }
    var theme = card.theme === 'dark' || card.theme === 'light' ? card.theme : 'light';
    if (card.density !== undefined && card.density !== 'fine' && card.density !== 'coarse') { recordUnknown(ctx, '未知 density，已回退 fine：' + card.density); }
    var root = makeEl('article', 'card-v2');
    root.setAttribute('data-theme', theme);
    var density = card.density === 'coarse' ? 'coarse' : (card.style && card.style.density === 'coarse' ? 'coarse' : 'fine');
    root.classList.add('card-v2-density-' + density);
    if (card.id) { root.setAttribute('data-card-id', String(card.id)); }
    if (card.kind) { root.setAttribute('data-kind', String(card.kind)); }
    applySurface(card, root, ctx);
    if (card.style && isPlainObject(card.style)) {
      if (!applyStyle(card, root, ctx)) {
        root.unknown = ctx.unknown;
        root.unknownBlocks = ctx.unknownBlocks;
        return root;
      }
    }
    // 主路径是契约的 card.sections（[{role, children:[...]}]）；card.blocks 仅作兼容：
    // 旧格式无 sections 时把 blocks 当作单个 body 章节的 children，不作为主路径。
    var sections = Array.isArray(card.sections) ? card.sections : (Array.isArray(card.blocks) ? [{ role: 'body', children: card.blocks }] : []);
    var footerEl = null;
    sections.forEach(function (section) {
      if (!isPlainObject(section) || !Array.isArray(section.children)) { recordUnknown(ctx, '章节结构不合法'); return; }
      var role = section.role || 'body';
      var secEl = makeEl('section', 'card-v2-' + role);
      if (role === 'footer') { footerEl = secEl; }
      section.children.forEach(function (child) {
        var childEl = renderNode(child, ctx, 0);
        if (childEl) { secEl.appendChild(childEl); }
      });
      root.appendChild(secEl);
    });
    var slots = resolveSlots(card, hostSlots);
    var slotActions = Array.isArray(slots.actions) ? slots.actions : [];
    var slotActionObjs = [];
    slotActions.forEach(function (item) {
      if (typeof item === 'string') {
        var action = ctx.actionMap.get(item);
        if (!action) { recordUnknown(ctx, '孤立 actionRef：' + item); return; }
        slotActionObjs.push(action);
      } else if (isPlainObject(item) && item.id) {
        var registered = ctx.actionMap.get(item.id);
        if (registered) { slotActionObjs.push(registered); }
        else { recordUnknown(ctx, '孤立 actionRef：' + item.id); }
      }
    });
    var mountTarget = footerEl || root;
    if (slotActionObjs.length > 0) {
      mountTarget.appendChild(renderActions(slotActionObjs, 'footer', ctx));
    }
    var updatedEl = renderUpdatedAt(slots.updatedAt, ctx);
    if (updatedEl) { mountTarget.appendChild(updatedEl); }
    mountTarget.appendChild(renderFeedback(card, ctx));
    root.unknown = ctx.unknown;
    root.unknownBlocks = ctx.unknownBlocks;
    return root;
  }
  // [结束] 函数 renderCard

  var CardV2Renderer = {
    renderCard: renderCard,
    renderNode: function (node, hostSlots) {
      ensureStyle();
      var ctx = createContext({ id: '', version: 1, kind: '' });
      if (hostSlots) { buildActionMap(hostSlots.actions, ctx); }
      var el = renderNode(node, ctx, 0);
      if (el) { el.unknown = ctx.unknown; el.unknownBlocks = ctx.unknownBlocks; }
      return el;
    },
    renderBlock: function (node, ctx) {
      ensureStyle();
      var context = ctx || createContext({ id: '', version: 1, kind: '' });
      return renderBlock(node, context);
    },
    renderContainer: function (node, ctx) {
      ensureStyle();
      var context = ctx || createContext({ id: '', version: 1, kind: '' });
      return renderContainer(node, context, 0);
    },
    renderActions: renderActions,
    renderFeedback: renderFeedback,
    resolveSlots: resolveSlots,
    ACCENTS: ACCENTS,
    VERSION: VERSION
  };

  // [开始] 函数 expose（挂载全局与模块导出）
  if (typeof global !== 'undefined') { global.CardV2Renderer = CardV2Renderer; }
  if (typeof module !== 'undefined' && module.exports) { module.exports = CardV2Renderer; }
  if (typeof exports !== 'undefined') { exports.CardV2Renderer = CardV2Renderer; }
  // [结束] 函数 expose

})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
