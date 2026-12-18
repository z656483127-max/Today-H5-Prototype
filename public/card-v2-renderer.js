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
  // 反馈唯一入口（task-115）：独立用户卡片反馈路由，不依赖管理总开关；管理端点保持关闭、此文件禁止再调。
  var CARD_FEEDBACK_URL = '/api/tomorrow/feedback/card';
  var ADJUST_MAX_LENGTH = 2000; // CARD-SCHEMA feedback.adjustMaxLength（契约上限；服务端写口另有更严实现，失败时如实展示）
  var hostContextWarned = false; // 第二参误传 hostContext 时只 warn 一次
  // [结束] 常量 VERSION

  // [开始] 常量 ACCENTS（11 个色板）
  var ACCENTS = ['sky', 'teal', 'cyan', 'amber', 'rose', 'emerald', 'indigo', 'red', 'green', 'slate', 'orange'];
  var ACTION_COLORS = ['sky', 'red'];
  var ACTION_NAMES = ['chat.composer.fill', 'web.open', 'connector.navigate'];
  var FEEDBACK_KINDS = ['useful', 'not_interested', 'adjust', 'report'];
  var MOUNTS = ['footer', 'inline', 'icon'];
  // [开始] 常量 CHART_KINDS（K1 契约对齐：schemaV2.js chart.kind 枚举，含 dots）
  var CHART_KINDS = ['line', 'bar', 'donut', 'gauge', 'stacked', 'gantt', 'sparkline', 'route', 'dots'];
  var STAGE_STATES = ['locked', 'active', 'done'];
  var STREAK_STATES = ['done', 'pending', 'unknown'];
  // [结束] 常量 CHART_KINDS
  // [结束] 常量 ACCENTS

  // [开始] 常量 结构白名单（CARD-SCHEMA §三/§四/§十一：结构/块/动作/槽位 fail-closed 共用）
  var LEAF_TYPES = ['checklist', 'callout', 'text', 'list', 'kv', 'quote', 'timeline', 'table', 'progress', 'image', 'link', 'divider', 'spacer', 'badge', 'chip', 'icon'];
  var COMPOSITE_TYPES = ['statTile', 'newsRow', 'stageBadge', 'dotStreak', 'eventRow', 'progressGroup', 'expandable', 'chart'];
  var SECTION_ROLES = ['header', 'title', 'subtitle', 'body', 'footer'];
  var SLOT_KEYS = ['actions', 'updatedAt'];
  // [结束] 常量 结构白名单

  // [开始] 函数 sessionHeaders（demo 模式带 x-p5-session，账号模式靠 cookie；与主页面共用令牌）
  var sessionTokenPromise = null;
  function sessionToken() {
    if (typeof window !== 'undefined' && typeof window.__tmSessionToken === 'function') return window.__tmSessionToken();
    if (!sessionTokenPromise) {
      var base = (typeof window !== 'undefined' && typeof window.TOMORROW_API_BASE === 'string') ? window.TOMORROW_API_BASE.replace(/\/+$/, '') : '';
      sessionTokenPromise = fetch(base + '/api/tomorrow/session', { method: 'POST', cache: 'no-store' })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (j) { return (j && j.token) || null; })
        .catch(function () { return null; });
    }
    return sessionTokenPromise;
  }
  function withSessionHeaders(headers) {
    return sessionToken().then(function (token) {
      var h = {};
      Object.keys(headers || {}).forEach(function (k) { h[k] = headers[k]; });
      if (token) h['x-p5-session'] = token;
      return h;
    });
  }
  // [结束] 函数 sessionHeaders
  // [开始] 函数 apiGet（v3 纪律，原样保留；补 demo 会话头）
  async function apiGet(path) { if (window.TomorrowAPI && window.TomorrowAPI.get) return window.TomorrowAPI.get(path); try { const headers = await withSessionHeaders({ 'X-Requested-With': 'fetch' }); const r = await fetch(path, { credentials: 'include', headers: headers}); if (!r.ok) throw new Error('http ' + r.status); return await r.json();} catch (e) { return null;}}
  // [结束] 函数 apiGet

  // [开始] 函数 apiPost（反馈专用，同风格 POST JSON）
  async function apiPost(path, body) { try { const headers = await withSessionHeaders({ 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }); const r = await fetch(path, { method: 'POST', credentials: 'include', headers: headers, body: JSON.stringify(body) }); if (!r.ok) throw new Error('http ' + r.status); return await r.json(); } catch (e) { return null; } }
  // [结束] 函数 apiPost

  // [开始] 函数 apiCardFeedback（独立用户反馈 API 请求：保留 HTTP status 与 JSON，用于区分 applied/409/403）
  async function apiCardFeedback(method, body) {
    try {
      var api = typeof window !== 'undefined' ? window.TomorrowAPI : null;
      if (!api) { return { status: 0, ok: false, data: null, error: 'api_unavailable' }; }
      var result = method === 'GET'
        ? (typeof api.getResult === 'function' ? await api.getResult(CARD_FEEDBACK_URL) : null)
        : (typeof api.sendResult === 'function' ? await api.sendResult(method, CARD_FEEDBACK_URL, body) : null);
      if (!result) { return { status: 0, ok: false, data: null, error: 'api_unavailable' }; }
      return { status: result.status || 0, ok: !!result.ok, data: result.data || null, error: result.error };
    } catch (error) {
      return { status: 0, ok: false, data: null, error: error && error.message ? error.message : 'network_error' };
    }
  }
  // [结束] 函数 apiCardFeedback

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
      "/* ===== 设计令牌（唯一来源）===== */",
      "/* K5 主题显式对称：light 令牌同时挂在 :root 与 [data-theme=\"light\"]，",
      "   保证暗色宿主内的浅色卡仍然显式使用浅色令牌（反之 dark 同理） */",
      ":root,[data-theme=\"light\"]{",
      "--cv-bg:#f2f2f7;--cv-surface:#ffffff;--cv-surface-2:#f5f5f7;--cv-surface-3:#ebebf0;",
      "--cv-ink:#1d1d1f;--cv-ink-2:#4b4b50;--cv-ink-3:#6e6e73;--cv-on-brand:#ffffff;",
      "--cv-brand:#0071e3;--cv-brand-hover:color-mix(in srgb, var(--cv-brand), #000 8%);",
      "--cv-brand-soft:color-mix(in srgb, var(--cv-brand) 10%, var(--cv-surface));",
      "--cv-warning:#a85a00;--cv-warning-soft:color-mix(in srgb, var(--cv-warning) 8%, var(--cv-surface));",
      "--cv-success:#34c759;--cv-danger:#ff3b30;",
      "--cv-brand-btn:var(--cv-brand);--cv-brand-btn-hover:var(--cv-brand-hover);--cv-danger-btn:#d70015;--cv-danger-btn-hover:#c60013;--cv-danger-text:#d70015;",
      "--cv-danger-soft:color-mix(in srgb, var(--cv-danger) 8%, var(--cv-surface));",
      "--cv-line-card:rgba(0,0,0,0.04);--cv-line-soft:rgba(0,0,0,0.06);--cv-line-strong:rgba(0,0,0,0.16);",
      "--cv-focus-ring:color-mix(in srgb, var(--cv-brand) 40%, transparent);",
      "--cv-font-stack:-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",sans-serif;",
      "--cv-font-title:20px;--cv-font-subtitle:17px;--cv-font-body:15px;--cv-font-aux:13px;--cv-font-label:11px;",
      "--cv-weight-title:600;--cv-weight-body:400;--cv-weight-label:500;--cv-weight-strong:600;",
      "--cv-lh-title:1.5;--cv-lh-body:1.6;--cv-lh-aux:1.5;--cv-tracking-label:0.02em;",
      "--cv-space-1:4px;--cv-space-2:8px;--cv-space-3:12px;--cv-space-4:16px;--cv-space-5:24px;--cv-space-6:32px;",
      "--cv-space-card:var(--cv-space-5);--cv-space-section:var(--cv-space-4);",
      "--cv-radius-card:16px;--cv-radius-btn:10px;--cv-radius-tile:12px;--cv-radius-badge:6px;",
      "--cv-radius-xs:2px;--cv-radius-full:999px;",
      "--cv-hairline:1px;--cv-touch-target:44px;--cv-focus-width:3px;",
      "--cv-progress-height:8px;--cv-dot-size:10px;--cv-sparkline-height:48px;--cv-spark-gap:2px;--cv-chart-height:96px;",
      "--cv-icon-min:36px;--cv-quote-bar:3px;--cv-gradient-angle:135deg;",
      "--cv-shadow-card:0 2px 16px rgba(0,0,0,0.08);--cv-shadow-tile:0 1px 2px rgba(0,0,0,0.04);",
      "--cv-shadow-floating:0 8px 28px rgba(0,0,0,0.12);",
      "--cv-transition-fast:150ms ease-out;--cv-transition-med:200ms ease-out;",
      "--cv-tracking-title:-0.01em;--cv-kv-label-min:4em;--cv-spark-opacity:var(--cv-spark-opacity);--cv-press-scale:0.98;--cv-disabled-opacity:0.5;--cv-accent-tint:6%;--cv-danger-border-mix:40%;",
      "--cv-accent-sky:#0a84ff;--cv-accent-teal:#64d2ff;--cv-accent-cyan:#32ade6;--cv-accent-amber:#ff9f0a;",
      "--cv-accent-rose:#ff375f;--cv-accent-emerald:#30d158;--cv-accent-indigo:#5e5ce6;--cv-accent-red:#ff453a;",
      "--cv-accent-green:#34c759;--cv-accent-slate:#8e8e93;--cv-accent-orange:#ff6a00;",
      "}",
      "[data-theme=\"dark\"]{",
      "--cv-bg:#000000;--cv-surface:#1c1c1e;--cv-surface-2:#2c2c2e;--cv-surface-3:#3a3a3c;",
      "--cv-ink:#f5f5f7;--cv-ink-2:#a1a1a6;--cv-ink-3:#8e8e93;",
      "--cv-brand:#0a84ff;--cv-success:#30d158;--cv-danger:#ff453a;--cv-warning:#ff9f0a;",
      "--cv-brand-btn:#0071e3;--cv-brand-btn-hover:#0068d1;--cv-danger-btn:#d70015;--cv-danger-btn-hover:#c60013;--cv-danger-text:#ff453a;",
      "--cv-line-card:rgba(255,255,255,0.06);--cv-line-soft:rgba(255,255,255,0.08);--cv-line-strong:rgba(255,255,255,0.18);",
      "--cv-shadow-card:0 2px 16px rgba(0,0,0,0.5);--cv-shadow-tile:0 1px 2px rgba(0,0,0,0.4);",
      "--cv-shadow-floating:0 8px 28px rgba(0,0,0,0.6);",
      "}",
      "/* K6：style.theme 显式主题对 {light:{foreground,background,border}, dark:{...}} → 覆盖卡面三元色 */",
      ".card-v2[data-theme=\"light\"]{color:var(--card-v2-tl-fg,var(--cv-ink));background:var(--card-v2-tl-bg,var(--cv-surface));border-color:var(--card-v2-tl-bd,var(--cv-line-card));}",
      ".card-v2[data-theme=\"dark\"]{color:var(--card-v2-td-fg,var(--cv-ink));background:var(--card-v2-td-bg,var(--cv-surface));border-color:var(--card-v2-td-bd,var(--cv-line-card));}",
      "/* ===== 卡片外壳：16px 圆角 + 柔阴影 + 0.04 边框 ===== */",
      ".card-v2{position:relative;display:flex;flex-direction:column;gap:var(--cv-space-section);max-width:100%;padding:var(--cv-space-card);background:var(--cv-surface);color:var(--cv-ink);border:var(--cv-hairline) solid var(--cv-line-card);border-radius:var(--cv-radius-card);box-shadow:var(--cv-shadow-card);font-family:var(--cv-font-stack);font-size:var(--cv-font-body);font-weight:var(--cv-weight-body);line-height:var(--cv-lh-body);text-align:left;-webkit-font-smoothing:antialiased;}",
      ".card-v2 *{box-sizing:border-box;}",
      ".card-v2 :where(p,ul,ol,dl,dd,blockquote,figure,pre){margin:0;}",
      ".card-v2 :where(p,li,dd,blockquote){overflow-wrap:anywhere;}",
      ".card-v2 > section:empty{display:none;}",
      ".card-v2-surface-gradient{background:linear-gradient(var(--card-v2-gradient-angle,var(--cv-gradient-angle)),var(--card-v2-gradient-from),var(--card-v2-gradient-to));}",
      "/* ===== 字体层级：标签 11 / 辅助 13 / 正文 15 / 副标题 17 / 标题 20 ===== */",
      ".card-v2-header{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-space-1) var(--cv-space-2);color:var(--cv-ink-3);font-size:var(--cv-font-label);font-weight:var(--cv-weight-label);line-height:var(--cv-lh-aux);letter-spacing:var(--cv-tracking-label);text-transform:uppercase;}",
      ".card-v2-header .card-v2-text{font-size:inherit;font-weight:inherit;line-height:inherit;color:inherit;}",
      ".card-v2-title{color:var(--cv-ink);font-size:var(--cv-font-title);font-weight:var(--cv-weight-title);line-height:var(--cv-lh-title);letter-spacing:var(--cv-tracking-title);}",
      ".card-v2-title .card-v2-text{font-size:inherit;font-weight:inherit;line-height:inherit;color:inherit;}",
      ".card-v2-subtitle{color:var(--cv-ink-2);font-size:var(--cv-font-subtitle);font-weight:var(--cv-weight-body);line-height:var(--cv-lh-aux);}",
      ".card-v2-subtitle .card-v2-text{font-size:inherit;font-weight:inherit;line-height:inherit;color:inherit;}",
      ".card-v2-header + .card-v2-title{margin-top:calc(-1 * var(--cv-space-2));}",
      ".card-v2-title + .card-v2-subtitle{margin-top:calc(-1 * var(--cv-space-2));}",
      ".card-v2-body{display:flex;flex-direction:column;gap:var(--cv-space-3);}",
      ".card-v2-footer{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-space-2);}",
      ".card-v2-footer .card-v2-updated{margin-left:auto;}",
      ".card-v2-container-row{display:flex;flex-wrap:wrap;gap:var(--cv-space-3);}",
      ".card-v2-container-col{display:flex;flex-direction:column;gap:var(--cv-space-3);}",
      "/* K7 溢出防御：grid 子项允许收缩到 0；容器内容超出时改为容器内滚动（契约 fr 语义不变） */",
      ".card-v2-container-grid > *{min-width:0;}",
      ".card-v2-container-grid{display:grid;gap:var(--cv-space-3);overflow-x:auto;}",
      "/* ===== 文本 / 列表 / 键值 ===== */",
      ".card-v2-text{color:var(--cv-ink);font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      ".card-v2-list{display:flex;flex-direction:column;gap:var(--cv-space-1);margin:0;padding-left:var(--cv-space-5);color:var(--cv-ink);font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      ".card-v2-list li{padding-left:var(--cv-space-1);}",
      ".card-v2-list li::marker{color:var(--cv-ink-3);}",
      ".card-v2-kv{display:grid;grid-template-columns:minmax(var(--cv-kv-label-min),max-content) 1fr;gap:var(--cv-space-2) var(--cv-space-4);color:var(--cv-ink);font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      ".card-v2-kv dt{color:var(--cv-ink-2);font-weight:var(--cv-weight-body);white-space:nowrap;}",
      ".card-v2-kv dd{margin:0;text-align:left;font-weight:var(--cv-weight-strong);}",
      ".card-v2-callout{padding:var(--cv-space-4);color:var(--cv-ink);background:var(--cv-surface-2);border:var(--cv-hairline) solid var(--cv-line-soft);border-left:var(--cv-quote-bar) solid var(--cv-accent,var(--cv-brand));border-radius:var(--cv-radius-tile);font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      ".card-v2-quote{margin:0;padding:var(--cv-space-3) var(--cv-space-4);color:var(--cv-ink-2);background:var(--cv-surface-2);border-left:var(--cv-quote-bar) solid var(--cv-accent,var(--cv-brand));border-radius:var(--cv-radius-xs);font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      ".card-v2-quote cite{display:block;margin-top:var(--cv-space-1);color:var(--cv-ink-3);font-size:var(--cv-font-aux);font-style:normal;}",
      ".card-v2-timeline{display:flex;flex-direction:column;gap:var(--cv-space-1);margin:0;padding:0;list-style:none;font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      ".card-v2-timeline li{display:flex;gap:var(--cv-space-2);align-items:baseline;}",
      ".card-v2-timeline time{flex:none;min-width:var(--cv-space-6);color:var(--cv-ink-3);font-size:var(--cv-font-aux);font-variant-numeric:tabular-nums;}",
      ".card-v2-table{width:100%;table-layout:fixed;overflow:hidden;border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-tile);border-collapse:separate;border-spacing:0;color:var(--cv-ink);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-table th,.card-v2-table td{padding:var(--cv-space-2) var(--cv-space-3);text-align:left;border-bottom:var(--cv-hairline) solid var(--cv-line-soft);overflow-wrap:anywhere;}",
      ".card-v2-table th{background:var(--cv-surface-2);color:var(--cv-ink-2);font-weight:var(--cv-weight-strong);}",
      ".card-v2-table tr:last-child td{border-bottom:none;}",
      ".card-v2-progress{color:var(--cv-ink-2);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-progress-track{height:var(--cv-progress-height);margin-top:var(--cv-space-1);overflow:hidden;background:var(--cv-surface-3);border-radius:var(--cv-radius-full);}",
      ".card-v2-progress-fill{height:100%;background:var(--cv-brand);border-radius:var(--cv-radius-full);}",
      ".card-v2-badge,.card-v2-chip{display:inline-flex;align-items:center;gap:var(--cv-space-1);padding:var(--cv-space-1) var(--cv-space-2);color:var(--cv-ink-2);background:var(--cv-surface-2);border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-badge);font-size:var(--cv-font-label);font-weight:var(--cv-weight-label);line-height:var(--cv-lh-aux);letter-spacing:var(--cv-tracking-label);white-space:nowrap;}",
      ".card-v2-divider{margin:0;border:none;border-top:var(--cv-hairline) solid var(--cv-line-soft);}",
      ".card-v2-link{color:var(--cv-brand);font-size:inherit;text-decoration:underline;text-decoration-thickness:var(--cv-hairline);text-underline-offset:var(--cv-space-1);}",
      ".card-v2-image{display:block;max-width:100%;height:auto;border:var(--cv-hairline) solid var(--cv-line-card);border-radius:var(--cv-radius-tile);}",
      ".card-v2-checklist{display:flex;flex-direction:column;gap:var(--cv-space-1);margin:0;padding:0;list-style:none;font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      "/* ===== 复合块 ===== */",
      ".card-v2-stat-tile{display:flex;flex-direction:column;gap:var(--cv-space-1);padding:var(--cv-space-4);background:color-mix(in srgb,var(--cv-accent,var(--cv-brand)) var(--cv-accent-tint),var(--cv-surface-2));border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-tile);box-shadow:var(--cv-shadow-tile);}",
      ".card-v2-stat-label{color:var(--cv-ink-2);font-size:var(--cv-font-label);font-weight:var(--cv-weight-label);line-height:var(--cv-lh-aux);letter-spacing:var(--cv-tracking-label);}",
      ".card-v2-stat-value{color:var(--cv-ink);font-size:var(--cv-font-title);font-weight:var(--cv-weight-title);line-height:var(--cv-lh-title);font-variant-numeric:tabular-nums;}",
      ".card-v2-stat-delta{color:var(--cv-ink-2);font-size:var(--cv-font-aux);font-weight:var(--cv-weight-strong);line-height:var(--cv-lh-aux);font-variant-numeric:tabular-nums;}",
      ".card-v2-news-row{display:flex;flex-direction:column;gap:var(--cv-space-1);padding:var(--cv-space-4);background:var(--cv-surface);border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-tile);}",
      ".card-v2-news-row .card-v2-badge{align-self:flex-start;}",
      ".card-v2-news-title{color:var(--cv-ink);font-size:var(--cv-font-body);font-weight:var(--cv-weight-strong);line-height:var(--cv-lh-aux);}",
      ".card-v2-news-desc{color:var(--cv-ink-2);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-news-meta{color:var(--cv-ink-3);font-size:var(--cv-font-label);line-height:var(--cv-lh-aux);letter-spacing:var(--cv-tracking-label);}",
      ".card-v2-stage-badge{display:inline-flex;align-items:center;gap:var(--cv-space-2);padding:var(--cv-space-1) var(--cv-space-2);background:var(--cv-surface-2);border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-full);font-size:var(--cv-font-aux);font-weight:var(--cv-weight-strong);line-height:var(--cv-lh-aux);}",
      ".card-v2-stage-badge .card-v2-badge{padding:0;background:transparent;border:none;color:var(--cv-accent,var(--cv-brand));}",
      ".card-v2-dot-streak{display:flex;gap:var(--cv-space-2);}",
      ".card-v2-dot{width:var(--cv-dot-size);height:var(--cv-dot-size);background:var(--cv-surface-3);border-radius:var(--cv-radius-full);}",
      ".card-v2-dot.is-done{background:var(--cv-success);}",
      ".card-v2-dot.is-missed{background:var(--cv-danger);}",
      ".card-v2-event-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--cv-space-1) var(--cv-space-2);font-size:var(--cv-font-body);line-height:var(--cv-lh-body);}",
      ".card-v2-event-row time{color:var(--cv-ink-3);font-size:var(--cv-font-aux);font-variant-numeric:tabular-nums;}",
      ".card-v2-sparkline{display:flex;align-items:flex-end;gap:var(--cv-spark-gap);height:var(--cv-sparkline-height);}",
      ".card-v2-spark-bar{flex:1;min-height:var(--cv-radius-xs);background:var(--cv-brand);border-radius:var(--cv-radius-xs) var(--cv-radius-xs) 0 0;opacity:var(--cv-spark-opacity);}",
      "/* ===== K1 契约图表：line/bar/donut/gauge/stacked/gantt/route/dots（简单 SVG/CSS 渲染，受控占位兜底）===== */",
      ".card-v2-chart{display:block;width:100%;height:var(--cv-chart-height);overflow:hidden;background:var(--cv-surface-2);border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-tile);padding:var(--cv-space-2);}",
      ".card-v2-chart svg{display:block;width:100%;height:100%;}",
      ".card-v2-chart .card-v2-chart-caption{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;}",
      ".card-v2-chart-gauge-center{font-size:var(--cv-font-aux);font-weight:var(--cv-weight-strong);fill:var(--cv-ink);}",
      ".card-v2-chart-placeholder{display:flex;align-items:center;justify-content:center;height:var(--cv-chart-height);padding:var(--cv-space-3);color:var(--cv-ink-2);background:var(--cv-surface-2);border:var(--cv-hairline) dashed var(--cv-line-strong);border-radius:var(--cv-radius-tile);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);text-align:center;}",
      ".card-v2-expandable summary{cursor:pointer;color:var(--cv-brand);font-size:var(--cv-font-aux);font-weight:var(--cv-weight-strong);line-height:var(--cv-lh-aux);}",
      ".card-v2-expandable[open] summary{margin-bottom:var(--cv-space-2);}",
      "/* ===== 按钮：主实色 / 次描边；圆角 10，hover 深 8%，按下 0.98 ===== */",
      ".card-v2-actions{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-space-2);}",
      ".card-v2-action{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:var(--cv-space-1);padding:var(--cv-space-2) var(--cv-space-3);color:var(--cv-ink);background:var(--cv-surface);border:var(--cv-hairline) solid var(--cv-line-strong);border-radius:var(--cv-radius-btn);font-family:var(--cv-font-stack);font-size:var(--cv-font-aux);font-weight:var(--cv-weight-strong);line-height:var(--cv-lh-aux);white-space:nowrap;cursor:pointer;transition:background-color var(--cv-transition-fast),border-color var(--cv-transition-fast),color var(--cv-transition-fast),transform var(--cv-transition-fast),box-shadow var(--cv-transition-fast);}",
      ".card-v2-action:hover{background:var(--cv-surface-2);border-color:var(--cv-ink-3);}",
      ".card-v2-action:active{transform:scale(var(--cv-press-scale));}",
      ".card-v2-action:focus-visible{outline:none;box-shadow:0 0 0 var(--cv-focus-width) var(--cv-focus-ring);}",
      ".card-v2-action.is-primary{color:var(--cv-on-brand);background:var(--cv-brand-btn);border-color:var(--cv-brand-btn);}",
      ".card-v2-action.is-primary:hover{background:var(--cv-brand-btn-hover);border-color:var(--cv-brand-btn-hover);}",
      ".card-v2-action.is-red{color:var(--cv-danger-text);background:var(--cv-surface);border-color:color-mix(in srgb,var(--cv-danger) var(--cv-danger-border-mix),var(--cv-line-strong));}",
      ".card-v2-action.is-red.is-primary{color:var(--cv-on-brand);background:var(--cv-danger-btn);border-color:var(--cv-danger-btn);}",
      ".card-v2-action.is-red.is-primary:hover{background:var(--cv-danger-btn-hover);border-color:var(--cv-danger-btn-hover);}",
      ".card-v2-action-icon{padding:var(--cv-space-2);min-width:var(--cv-icon-min);}",
      ".card-v2-action:disabled{opacity:var(--cv-disabled-opacity);cursor:default;transform:none;}",
      "/* A3 消费面：pending_confirmation 确认集群（确认按钮 + 链接预览/说明，替换原动作按钮） */",
      ".card-v2-confirm{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-space-2);}",
      ".card-v2-confirm-url{display:inline-flex;align-items:center;max-width:min(320px,100%);padding:0 var(--cv-space-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--cv-ink-2);background:var(--cv-surface-2);border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-badge);font-size:var(--cv-font-label);line-height:var(--cv-lh-aux);}",
      ".card-v2-confirm-note{color:var(--cv-ink-3);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-feedback{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-space-2);}",
      ".card-v2-feedback-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;padding:var(--cv-space-1) var(--cv-space-3);color:var(--cv-ink-2);background:transparent;border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-btn);font-family:var(--cv-font-stack);font-size:var(--cv-font-aux);font-weight:var(--cv-weight-body);line-height:var(--cv-lh-aux);white-space:nowrap;cursor:pointer;transition:background-color var(--cv-transition-fast),border-color var(--cv-transition-fast),color var(--cv-transition-fast),transform var(--cv-transition-fast),box-shadow var(--cv-transition-fast);}",
      ".card-v2-feedback-btn:hover{color:var(--cv-ink);background:var(--cv-surface-2);border-color:var(--cv-line-strong);}",
      ".card-v2-feedback-btn:active{transform:scale(var(--cv-press-scale));}",
      ".card-v2-feedback-btn:focus-visible{outline:none;box-shadow:0 0 0 var(--cv-focus-width) var(--cv-focus-ring);}",
      ".card-v2-feedback-btn:disabled{opacity:var(--cv-disabled-opacity);cursor:default;transform:none;}",
      ".card-v2-feedback-note{color:var(--cv-ink-3);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-updated{color:var(--cv-ink-3);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);font-variant-numeric:tabular-nums;}",
      ".card-v2-unknown{padding:var(--cv-space-4);color:var(--cv-danger-text);background:var(--cv-danger-soft);border:var(--cv-hairline) dashed var(--cv-danger);border-radius:var(--cv-radius-tile);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      "/* ===== 色板 / 密度 / 动效 ===== */",
      ".card-v2-accent-sky{--cv-accent:var(--cv-accent-sky);}.card-v2-accent-teal{--cv-accent:var(--cv-accent-teal);}",
      ".card-v2-accent-cyan{--cv-accent:var(--cv-accent-cyan);}.card-v2-accent-amber{--cv-accent:var(--cv-accent-amber);}",
      ".card-v2-accent-rose{--cv-accent:var(--cv-accent-rose);}.card-v2-accent-emerald{--cv-accent:var(--cv-accent-emerald);}",
      ".card-v2-accent-indigo{--cv-accent:var(--cv-accent-indigo);}.card-v2-accent-red{--cv-accent:var(--cv-accent-red);}",
      ".card-v2-accent-green{--cv-accent:var(--cv-accent-green);}.card-v2-accent-slate{--cv-accent:var(--cv-accent-slate);}",
      ".card-v2-accent-orange{--cv-accent:var(--cv-accent-orange);}",
      ".card-v2-density-coarse{--cv-space-section:var(--cv-space-5);}",
      ".card-v2-density-coarse .card-v2-action,.card-v2-density-coarse .card-v2-feedback-btn{min-height:var(--cv-touch-target);}",
      "@media (prefers-reduced-motion: reduce){.card-v2 *{transition:none !important;}}",
      "/* ===== progressGroup 行 / 今日点 / statTile miniBar ===== */",
      ".card-v2-progress-group{display:flex;flex-direction:column;gap:var(--cv-space-3);}",
      ".card-v2-progress-head{display:flex;align-items:baseline;justify-content:space-between;gap:var(--cv-space-2);}",
      ".card-v2-progress-label{color:var(--cv-ink-2);}",
      ".card-v2-progress-value{color:var(--cv-ink);font-weight:var(--cv-weight-strong);font-variant-numeric:tabular-nums;}",
      ".card-v2-dot.is-today{background:var(--cv-brand-soft);box-shadow:inset 0 0 0 var(--cv-hairline) var(--cv-brand);}",
      ".card-v2-mini-track{height:var(--cv-space-2);margin-top:var(--cv-space-1);overflow:hidden;background:var(--cv-surface-3);border-radius:var(--cv-radius-full);}",
      ".card-v2-mini-fill{height:100%;background:var(--cv-accent,var(--cv-brand));border-radius:var(--cv-radius-full);}",
      "/* K4：miniBar 契约数值数组 → 竖向分段条组，max 归一化显示比例 */",
      ".card-v2-mini-bars{display:flex;align-items:flex-end;gap:var(--cv-spark-gap);height:var(--cv-sparkline-height);margin-top:var(--cv-space-1);}",
      ".card-v2-mini-seg{flex:1;min-height:var(--cv-radius-xs);background:var(--cv-accent,var(--cv-brand));border-radius:var(--cv-radius-xs) var(--cv-radius-xs) 0 0;opacity:0.85;}",
      "",
      "/* ===== 反馈表单 / 状态 / 证据区（P1-4 / P1-6） ===== */",
      ".card-v2-feedback-form{display:flex;flex-direction:column;gap:var(--cv-space-2);width:100%;margin-top:var(--cv-space-1);}",
      ".card-v2-feedback-input{width:100%;min-height:var(--cv-space-6);padding:var(--cv-space-2) var(--cv-space-3);color:var(--cv-ink);background:var(--cv-surface-2);border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-btn);font-family:var(--cv-font-stack);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);resize:vertical;}",
      ".card-v2-feedback-input:focus-visible{outline:none;border-color:var(--cv-brand);box-shadow:0 0 0 var(--cv-focus-width) var(--cv-focus-ring);}",
      ".card-v2-feedback-note.is-error{color:var(--cv-danger-text);}",
      ".card-v2-evidence{display:flex;flex-direction:column;gap:var(--cv-space-1);padding-top:var(--cv-space-3);border-top:var(--cv-hairline) solid var(--cv-line-soft);color:var(--cv-ink-3);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-evidence-details summary{cursor:pointer;color:var(--cv-ink-2);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-evidence-title{color:var(--cv-ink-3);font-size:var(--cv-font-label);font-weight:var(--cv-weight-strong);letter-spacing:var(--cv-tracking-label);}",
      ".card-v2-evidence-basis{margin:0;padding-left:var(--cv-space-4);display:flex;flex-direction:column;gap:var(--cv-space-1);color:var(--cv-ink-2);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-evidence-sources{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-space-1) var(--cv-space-2);}",
      ".card-v2-evidence-source{display:inline-flex;align-items:center;max-width:100%;padding:0 var(--cv-space-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-badge);background:var(--cv-surface-2);color:var(--cv-ink-3);font-size:var(--cv-font-label);line-height:var(--cv-lh-aux);}",
      "/* A2 来源锚：valid → 可点击跳原始对话/记忆；其余状态 → 来源不可用（不裸报错） */",
      ".card-v2-evidence-source.is-link{color:var(--cv-brand);cursor:pointer;text-decoration:none;}",
      ".card-v2-evidence-source.is-link:hover{text-decoration:underline;}",
      ".card-v2-evidence-source.is-unavailable{color:var(--cv-ink-3);opacity:0.75;cursor:default;}",
      ".card-v2-evidence-warning{display:flex;flex-direction:column;gap:var(--cv-space-1);padding:var(--cv-space-2) var(--cv-space-3);border-left:var(--cv-quote-bar) solid var(--cv-warning);background:var(--cv-warning-soft);border-radius:var(--cv-radius-xs);color:var(--cv-ink-2);}",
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
      // K2：actionRef 挂载唯一性（契约：同一动作 id 全卡只能挂载一次）
      mountedActionIds: new Set(),
      // K2：footer 挂载的 actionRefs 收集（renderCard 阶段渲染到卡 footer）
      footerActionRefs: [],
      dispatched: new Set(),
      cardId: card && card.id ? String(card.id) : '',
      version: card && card.version !== undefined ? card.version : 1,
      kind: card && card.kind ? String(card.kind) : '',
      feedbackNoteEl: null,
      // CARD-SCHEMA rev3：结构/块/动作/槽位未知 → 整卡拒绝（fail-closed）；样式未知只丢属性（fail-soft）
      structureFailed: false,
      // 宿主上下文（P1-5）：taskId/taskVersion 是任务权威版本（不是 card.version）/ onFeedback 回调
      hostContext: null,
      reportTarget: null,
      reportTargetState: null,
      manageSnapshot: null
    };
  }
  // [结束] 函数 createContext

  // [开始] 函数 recordUnknown（记录未知项）
  function recordUnknown(ctx, message) {
    ctx.unknown.push(String(message));
  }
  // [结束] 函数 recordUnknown

  // [开始] 函数 applyStyle（CARD-SCHEMA rev3：样式层一律 fail-soft——未知键名/非法值只丢该属性并记 unknown，卡片照常渲染）
  function applyStyle(node, el, ctx) {
    if (node.style === undefined) { return true; }
    if (!isPlainObject(node.style)) { recordUnknown(ctx, '样式层不是对象，已整体忽略'); return true; }
    var style = node.style;
    var allowed = ['accent', 'tone', 'fontSizePx', 'radiusPx', 'gapPx', 'opacity', 'lineHeight', 'letterSpacingEm', 'color', 'backgroundColor', 'theme', 'density'];
    var keys = Object.keys(style);
    // 1) 未知【键名】：丢该属性，继续渲染（rev3 §十一.1）
    for (var i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) === -1) {
        recordUnknown(ctx, '未知样式属性已丢弃：' + keys[i]);
      }
    }
    // 2) 已知键名但【值】非法：同样只丢该属性，不整卡/整块回退（修复空壳卡/静默丢块）
    if (style.accent !== undefined) {
      if (ACCENTS.indexOf(style.accent) === -1) { recordUnknown(ctx, '未知 accent，已丢弃：' + style.accent); }
      else { el.classList.add('card-v2-accent-' + style.accent); }
    }
    if (style.tone !== undefined) {
      if (ACCENTS.indexOf(style.tone) === -1) { recordUnknown(ctx, '未知 tone，已丢弃：' + style.tone); }
      else { el.classList.add('card-v2-accent-' + style.tone); }
    }
    if (style.fontSizePx !== undefined) {
      if (!inRange(style.fontSizePx, 10, 72)) { recordUnknown(ctx, 'fontSizePx 超限，已丢弃'); }
      else { el.style.fontSize = style.fontSizePx + 'px'; }
    }
    if (style.radiusPx !== undefined) {
      if (!inRange(style.radiusPx, 0, 32)) { recordUnknown(ctx, 'radiusPx 超限，已丢弃'); }
      else { el.style.borderRadius = style.radiusPx + 'px'; }
    }
    if (style.gapPx !== undefined) {
      if (!inRange(style.gapPx, 0, 48)) { recordUnknown(ctx, 'gapPx 超限，已丢弃'); }
      else { el.style.gap = style.gapPx + 'px'; }
    }
    if (style.opacity !== undefined) {
      if (!inRange(style.opacity, 0, 1)) { recordUnknown(ctx, 'opacity 超限，已丢弃'); }
      else { el.style.opacity = String(style.opacity); }
    }
    if (style.lineHeight !== undefined) {
      if (!inRange(style.lineHeight, 1, 2)) { recordUnknown(ctx, 'lineHeight 超限，已丢弃'); }
      else { el.style.lineHeight = String(style.lineHeight); }
    }
    if (style.letterSpacingEm !== undefined) {
      if (!inRange(style.letterSpacingEm, -0.05, 0.2)) { recordUnknown(ctx, 'letterSpacingEm 超限，已丢弃'); }
      else { el.style.letterSpacing = style.letterSpacingEm + 'em'; }
    }
    if (style.color !== undefined) {
      if (!isValidHexColor(style.color)) { recordUnknown(ctx, 'color 非严格十六进制，已丢弃'); }
      else { el.style.color = style.color; }
    }
    if (style.backgroundColor !== undefined) {
      if (!isValidHexColor(style.backgroundColor)) { recordUnknown(ctx, 'backgroundColor 非严格十六进制，已丢弃'); }
      else { el.style.backgroundColor = style.backgroundColor; }
    }
    if (style.theme !== undefined) {
      if (style.theme === 'light' || style.theme === 'dark' || style.theme === 'auto') { el.setAttribute('data-theme', style.theme); }
      else if (isPlainObject(style.theme)) {
        // K6 契约：显式主题对 {light:{foreground,background,border}, dark:{foreground,background,border}}
        var pairOk = isPlainObject(style.theme.light) && isPlainObject(style.theme.dark) &&
          ['foreground', 'background', 'border'].every(function (k) {
            return typeof style.theme.light[k] === 'string' && typeof style.theme.dark[k] === 'string';
          });
        if (!pairOk) { recordUnknown(ctx, 'style.theme 对象需 light/dark 成对且含 foreground/background/border，已丢弃'); }
        else {
          var tlFg = surfaceColor(style.theme.light.foreground);
          var tlBg = surfaceColor(style.theme.light.background);
          var tlBd = surfaceColor(style.theme.light.border);
          var tdFg = surfaceColor(style.theme.dark.foreground);
          var tdBg = surfaceColor(style.theme.dark.background);
          var tdBd = surfaceColor(style.theme.dark.border);
          if (!tlFg || !tlBg || !tlBd || !tdFg || !tdBg || !tdBd) { recordUnknown(ctx, 'style.theme 颜色必须是受控色板名或十六进制，已丢弃'); }
          else {
            el.style.setProperty('--card-v2-tl-fg', tlFg);
            el.style.setProperty('--card-v2-tl-bg', tlBg);
            el.style.setProperty('--card-v2-tl-bd', tlBd);
            el.style.setProperty('--card-v2-td-fg', tdFg);
            el.style.setProperty('--card-v2-td-bg', tdBg);
            el.style.setProperty('--card-v2-td-bd', tdBd);
          }
        }
      }
      else { recordUnknown(ctx, '未知 style.theme，已丢弃：' + style.theme); }
    }
    if (style.density !== undefined) {
      if (style.density !== 'fine' && style.density !== 'coarse') { recordUnknown(ctx, '未知 density，已丢弃：' + style.density); }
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
  function dispatchBridgeAction(action, ctx, button) {
    if (ctx.dispatched.has(action.id)) { return; }
    ctx.dispatched.add(action.id);
    var eventName = '';
    if (action.action === 'chat.composer.fill') { eventName = 'card-v2:composer-fill'; }
    else if (action.action === 'web.open') { eventName = 'card-v2:web-open'; }
    else if (action.action === 'connector.navigate') { eventName = 'card-v2:connector-navigate'; }
    else { recordUnknown(ctx, '未知桥动作：' + action.action); ctx.dispatched.delete(action.id); return; }
    // A3 消费面：detail.element 携带被点击的按钮元素——宿主拦截（preventDefault）后需要原位替换
    // 成 pending_confirmation 确认集群（renderActionConfirmation）。字段只增不改，既有消费方不受影响。
    var event = new CustomEvent(eventName, { detail: { actionId: action.id, action: action.action, payload: action.payload || {}, element: button || null }, cancelable: true });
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

  // [开始] 函数 buildActionMap（动作层 fail-closed：未知动作名/重复 id/超限 → 标记整卡拒绝）
  function buildActionMap(actions, ctx) {
    if (actions === undefined) { return true; }
    if (!Array.isArray(actions)) { ctx.structureFailed = true; recordUnknown(ctx, '动作层不是数组'); return false; }
    if (actions.length > MAX_ACTIONS) { ctx.structureFailed = true; recordUnknown(ctx, '动作数超限：' + actions.length); return false; }
    var ok = true;
    actions.forEach(function (action) {
      if (!validateAction(action, ctx)) { ok = false; return; }
      ctx.actionIds.add(action.id);
      ctx.actionMap.set(action.id, action);
    });
    if (!ok) { ctx.structureFailed = true; }
    return ok;
  }
  // [结束] 函数 buildActionMap

  // [开始] 函数 failStructure（记录结构性未知并标记整卡拒绝；返回 false 便于串联）
  function failStructure(ctx, message) {
    ctx.structureFailed = true;
    recordUnknown(ctx, message);
    return false;
  }
  // [结束] 函数 failStructure

  // [开始] 函数 validateNodeTree（结构/块/容器/actionRefs/重复 id/深度/节点数未知 → 整卡拒绝）
  function validateNodeTree(nodes, ctx, depth, counter, actionIds) {
    if (!Array.isArray(nodes)) { return failStructure(ctx, '子节点不是数组'); }
    for (var i = 0; i < nodes.length; i++) {
      if (depth > MAX_DEPTH) { return failStructure(ctx, '嵌套深度超限'); }
      counter.count += 1;
      if (counter.count > MAX_NODES) { return failStructure(ctx, '总节点数超限'); }
      var node = nodes[i];
      if (!isPlainObject(node)) { return failStructure(ctx, '节点不是对象'); }
      if (typeof node.type !== 'string') { return failStructure(ctx, '块缺少类型'); }
      var type = node.type;
      if (node.id !== undefined) {
        var id = String(node.id);
        if (counter.ids.has(id)) { return failStructure(ctx, '重复块 id：' + id); }
        counter.ids.add(id);
      }
      if (type === 'container') {
        if (node.layout !== 'row' && node.layout !== 'col' && node.layout !== 'grid') { return failStructure(ctx, '未知容器布局：' + node.layout); }
        if (node.tracks !== undefined) {
          // K7 契约：tracks 只允许 grid 布局；1..8 条；unit auto（不得带 value）或 fr（value 1..12）
          if (node.layout !== 'grid') { return failStructure(ctx, '轨道只允许 grid 布局'); }
          if (!Array.isArray(node.tracks) || node.tracks.length === 0 || node.tracks.length > 8) { return failStructure(ctx, '轨道结构不合法'); }
          for (var t = 0; t < node.tracks.length; t++) {
            var track = node.tracks[t];
            var trackOk = isPlainObject(track) && ((track.unit === 'auto' && !Object.prototype.hasOwnProperty.call(track, 'value')) || (track.unit === 'fr' && inRange(track.value, 1, 12)));
            if (!trackOk) { return failStructure(ctx, '轨道结构不合法'); }
          }
        }
        if (node.gap !== undefined && !(typeof node.gap === 'number' && inRange(node.gap, 0, 48))) { return failStructure(ctx, '容器 gap 只接受字段化数值'); }
        if (!validateNodeTree(node.children, ctx, depth + 1, counter, actionIds)) { return false; }
      } else if (LEAF_TYPES.indexOf(type) !== -1 || COMPOSITE_TYPES.indexOf(type) !== -1) {
        if (type === 'list' || type === 'checklist' || type === 'kv' || type === 'timeline' || type === 'progressGroup') {
          if (!Array.isArray(node.items)) { return failStructure(ctx, '块结构不合法：' + type + '.items'); }
        }
        if (type === 'timeline') {
          if (node.at !== undefined && node.time !== undefined) { return failStructure(ctx, '时间线冲突字段 at/time'); }
          // K6 契约：items ≤24；text 必填字符串；at 缺失/非法 ISO 记 unknown（fail-soft，与服务端 unknown 语义一致）
          if (node.items.length > 24) { return failStructure(ctx, '时间线超限：' + node.items.length); }
          for (var ti = 0; ti < node.items.length; ti++) {
            var titem = node.items[ti];
            if (!isPlainObject(titem) || typeof titem.text !== 'string' || titem.text.length === 0) { return failStructure(ctx, '时间线条目形状不合法'); }
            if (!Object.prototype.hasOwnProperty.call(titem, 'at') || titem.at === null || !isValidIsoWithZone(titem.at)) { recordUnknown(ctx, '时间线 at 非法时间戳，已置空：' + ti); }
            if (titem.displayTime !== undefined && typeof titem.displayTime !== 'string') { return failStructure(ctx, '时间线 displayTime 不合法'); }
          }
        }
        if (type === 'table') {
          // K7 契约：columns 1..8 列字符串；rows ≤40；每行标量数组且长度 === 列数
          if (!Array.isArray(node.columns) || !Array.isArray(node.rows)) { return failStructure(ctx, '块结构不合法：table'); }
          if (node.columns.length === 0 || node.columns.length > 8 || !node.columns.every(function (c) { return typeof c === 'string'; })) { return failStructure(ctx, '表格列结构不合法'); }
          if (node.rows.length > 40) { return failStructure(ctx, '表格行数超限：' + node.rows.length); }
          for (var r = 0; r < node.rows.length; r++) {
            if (!Array.isArray(node.rows[r]) || node.rows[r].length !== node.columns.length) { return failStructure(ctx, '表格行宽不一致'); }
            for (var c = 0; c < node.rows[r].length; c++) {
              var cell = node.rows[r][c];
              if (!(typeof cell === 'string' || (typeof cell === 'number' && isFinite(cell)))) { return failStructure(ctx, '表格单元格不合法'); }
            }
          }
        }
        if (type === 'progressGroup') {
          // K6 契约：items ≤12；每项 {label str, ratio 0..1, value scalar}
          if (node.items.length > 12) { return failStructure(ctx, '进度组超限：' + node.items.length); }
          for (var pi = 0; pi < node.items.length; pi++) {
            var pitem = node.items[pi];
            if (!isPlainObject(pitem) || typeof pitem.label !== 'string' || !inRange(pitem.ratio, 0, 1) || !(typeof pitem.value === 'string' || (typeof pitem.value === 'number' && isFinite(pitem.value)))) { return failStructure(ctx, '进度组条目形状不合法'); }
          }
        }
        if (type === 'statTile') {
          // K4 契约：label/value 必填；miniBar 是 ≤100 的有限数值数组
          if (typeof node.label !== 'string' || node.label.length === 0) { return failStructure(ctx, 'statTile 缺少 label'); }
          if (!(typeof node.value === 'string' || (typeof node.value === 'number' && isFinite(node.value)))) { return failStructure(ctx, 'statTile.value 不合法'); }
          if (node.delta !== undefined && !(typeof node.delta === 'string' || (typeof node.delta === 'number' && isFinite(node.delta)))) { return failStructure(ctx, 'statTile.delta 不合法'); }
          if (node.tone !== undefined && ACCENTS.indexOf(node.tone) === -1) { return failStructure(ctx, 'statTile.tone 不合法'); }
          if (node.miniBar !== undefined && (!Array.isArray(node.miniBar) || node.miniBar.length > 100 || !node.miniBar.every(function (v) { return typeof v === 'number' && isFinite(v); }))) { return failStructure(ctx, 'statTile.miniBar 需为 ≤100 的有限数值数组'); }
        }
        if (type === 'stageBadge') {
          // K6 契约：number 整数 0..1000；state ∈ locked/active/done
          if (!Number.isInteger(node.number) || !inRange(node.number, 0, 1000) || typeof node.label !== 'string' || STAGE_STATES.indexOf(node.state) === -1) { return failStructure(ctx, 'stageBadge 形状不合法'); }
        }
        if (type === 'dotStreak') {
          // K6 契约：days ≤366；每项 {date: YYYY-MM-DD, state ∈ done/pending/unknown}
          if (!Array.isArray(node.days) || node.days.length > 366) { return failStructure(ctx, 'dotStreak 形状不合法'); }
          for (var d = 0; d < node.days.length; d++) {
            var day = node.days[d];
            if (!isPlainObject(day) || typeof day.date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day.date) || STREAK_STATES.indexOf(day.state) === -1) { return failStructure(ctx, 'dotStreak 条目形状不合法'); }
          }
        }
        if (type === 'eventRow') {
          // K6 契约：title 必填字符串；at 缺失/非法 ISO 记 unknown（fail-soft）
          if (typeof node.title !== 'string' || node.title.length === 0) { return failStructure(ctx, 'eventRow 缺少 title'); }
          if (node.displayTime !== undefined && typeof node.displayTime !== 'string') { return failStructure(ctx, 'eventRow.displayTime 不合法'); }
          if (node.place !== undefined && typeof node.place !== 'string') { return failStructure(ctx, 'eventRow.place 不合法'); }
          if (node.tone !== undefined && ACCENTS.indexOf(node.tone) === -1) { return failStructure(ctx, 'eventRow.tone 不合法'); }
          if (!Object.prototype.hasOwnProperty.call(node, 'at') || node.at === null || !isValidIsoWithZone(node.at)) { recordUnknown(ctx, 'eventRow at 非法时间戳，已置空'); }
        }
        if (type === 'expandable') {
          if (!Array.isArray(node.children)) { return failStructure(ctx, '块结构不合法：expandable.children'); }
          if (!validateNodeTree(node.children, ctx, depth + 1, counter, actionIds)) { return false; }
        }
        if (type === 'chart') {
          // K1 契约：kind 枚举（line/bar/donut/gauge/stacked/gantt/sparkline/route/dots）；
          // series [{label, points, tone?}]；points 元素为 finite 或 {x,y} / {start,end}（可带 label）
          if (CHART_KINDS.indexOf(node.kind) === -1) { return failStructure(ctx, '未知图表类型：' + node.kind); }
          if (typeof node.ariaLabel !== 'string' || node.ariaLabel.length === 0) { return failStructure(ctx, '图表缺少 ariaLabel'); }
          if (!Array.isArray(node.series) || node.series.length === 0 || node.series.length > 40) { return failStructure(ctx, '图表 series 结构不合法'); }
          var chartPointCount = 0;
          for (var si = 0; si < node.series.length; si++) {
            var s = node.series[si];
            if (!isPlainObject(s) || typeof s.label !== 'string') { return failStructure(ctx, '图表 series 结构不合法'); }
            if (s.tone !== undefined && ACCENTS.indexOf(s.tone) === -1) { return failStructure(ctx, '图表 tone 不合法'); }
            if (!Array.isArray(s.points) || s.points.length === 0 || s.points.length > 1000) { return failStructure(ctx, '图表 points 结构不合法'); }
            for (var qi = 0; qi < s.points.length; qi++) {
              chartPointCount += 1;
              if (chartPointCount > MAX_CHART_POINTS) { return failStructure(ctx, '图表数据点超限'); }
              var point = s.points[qi];
              if (typeof point === 'number' && isFinite(point)) { continue; }
              if (!isPlainObject(point)) { return failStructure(ctx, '图表数据点不合法'); }
              var xyOk = (typeof point.x === 'number' && isFinite(point.x)) && (typeof point.y === 'number' && isFinite(point.y));
              var rangeOk = (typeof point.start === 'number' && isFinite(point.start)) && (typeof point.end === 'number' && isFinite(point.end)) && point.end >= point.start;
              if (!xyOk && !rangeOk) { return failStructure(ctx, '图表数据点不合法'); }
              if (point.label !== undefined && typeof point.label !== 'string') { return failStructure(ctx, '图表数据点 label 不合法'); }
            }
          }
        }
        if (node.actionRefs !== undefined) {
          // K2 契约：actionRefs 是 [{id, mount, ariaLabel?}] 对象数组；mount ∈ inline/footer/icon；
          // 同一动作 id 全卡只允许挂载一次（mount 唯一性）。旧 string[] 兼容为 inline。
          if (!Array.isArray(node.actionRefs) || node.actionRefs.length > 20) { return failStructure(ctx, 'actionRefs 不是数组或超限'); }
          for (var a = 0; a < node.actionRefs.length; a++) {
            var ref = node.actionRefs[a];
            var refId = null;
            var refMount = 'inline';
            if (typeof ref === 'string') { refId = ref; }
            else if (isPlainObject(ref) && typeof ref.id === 'string') {
              refId = ref.id;
              if (ref.mount !== undefined) { refMount = ref.mount; }
              if (MOUNTS.indexOf(refMount) === -1) { return failStructure(ctx, 'actionRef 挂载点不合法：' + refMount); }
              if (refMount === 'icon' && (typeof ref.ariaLabel !== 'string' || ref.ariaLabel.length === 0)) { return failStructure(ctx, 'icon 挂载缺少 ariaLabel'); }
            } else { return failStructure(ctx, 'actionRef 形状不合法'); }
            if (!actionIds.has(refId)) { return failStructure(ctx, '孤立 actionRef：' + refId); }
            if (ctx.mountedActionIds.has(refId)) { return failStructure(ctx, 'actionRef 重复挂载：' + refId); }
            ctx.mountedActionIds.add(refId);
          }
        }
      } else {
        if (ctx.unknownBlocks.indexOf(type) === -1) { ctx.unknownBlocks.push(type); }
        return failStructure(ctx, '未知块类型：' + type);
      }
    }
    return true;
  }
  // [结束] 函数 validateNodeTree

  // [开始] 函数 validateDeclaredSlots（声明槽位形状：未知槽位键/缺 defaultValue → 整卡拒绝）
  function validateDeclaredSlots(slots, ctx) {
    if (slots === undefined) { return true; }
    if (!isPlainObject(slots)) { return failStructure(ctx, '声明槽位不是对象'); }
    var keys = Object.keys(slots);
    for (var i = 0; i < keys.length; i++) {
      if (SLOT_KEYS.indexOf(keys[i]) === -1) { return failStructure(ctx, '未知槽位：' + keys[i]); }
      var slot = slots[keys[i]];
      if (!isPlainObject(slot) || !Object.prototype.hasOwnProperty.call(slot, 'defaultValue')) { return failStructure(ctx, '槽位形状不合法：' + keys[i]); }
    }
    if (slots.actions !== undefined && !Array.isArray(slots.actions.defaultValue)) { return failStructure(ctx, '槽位 actions.defaultValue 不是数组'); }
    if (slots.updatedAt !== undefined) {
      var v = slots.updatedAt.defaultValue;
      if (v !== null && v !== undefined && typeof v !== 'string' && !isPlainObject(v)) { return failStructure(ctx, '槽位 updatedAt.defaultValue 形状不合法'); }
    }
    return true;
  }
  // [结束] 函数 validateDeclaredSlots

  // [开始] 函数 validateHostSlots（宿主注入槽位：未知槽位键/形状不合法 → 整卡拒绝）
  function validateHostSlots(hostSlots, ctx) {
    if (hostSlots === undefined) { return true; }
    if (!isPlainObject(hostSlots)) { return failStructure(ctx, '宿主槽位不是对象'); }
    var keys = Object.keys(hostSlots);
    for (var i = 0; i < keys.length; i++) {
      if (SLOT_KEYS.indexOf(keys[i]) === -1) { return failStructure(ctx, '未知槽位：' + keys[i]); }
    }
    if (Object.prototype.hasOwnProperty.call(hostSlots, 'actions') && !Array.isArray(hostSlots.actions)) { return failStructure(ctx, '宿主槽位 actions 不是数组'); }
    if (Object.prototype.hasOwnProperty.call(hostSlots, 'updatedAt')) {
      var v = hostSlots.updatedAt;
      if (v !== null && v !== undefined && typeof v !== 'string' && !isPlainObject(v)) { return failStructure(ctx, '宿主槽位 updatedAt 形状不合法'); }
    }
    return true;
  }
  // [结束] 函数 validateHostSlots

  // [开始] 函数 collectSlotActions（槽位动作引用必须能在动作表解析，孤立引用 → 整卡拒绝）
  function collectSlotActions(slotActions, ctx) {
    var list = [];
    if (!Array.isArray(slotActions)) { failStructure(ctx, '槽位动作不是数组'); return null; }
    for (var i = 0; i < slotActions.length; i++) {
      var item = slotActions[i];
      var actionId = null;
      if (typeof item === 'string') { actionId = item; }
      else if (isPlainObject(item) && typeof item.id === 'string') { actionId = item.id; }
      else { failStructure(ctx, '槽位动作形状不合法'); return null; }
      var action = ctx.actionMap.get(actionId);
      if (!action) { failStructure(ctx, '孤立 actionRef：' + actionId); return null; }
      list.push(action);
    }
    return list;
  }
  // [结束] 函数 collectSlotActions

  // [开始] 函数 renderActionButton（单个动作按钮；icon 挂载带 aria-label，K2 契约对齐）
  function renderActionButton(action, mount, ctx, ariaLabel) {
    var registered = ctx.actionMap.get(action.id);
    if (!registered) { recordUnknown(ctx, '孤立 actionRef：' + action.id); return null; }
    var btn = makeEl('button', 'card-v2-action', registered.label || '');
    btn.type = 'button';
    if (registered.variant === 'primary') { btn.classList.add('is-primary'); }
    if (registered.color === 'red') { btn.classList.add('is-red'); }
    if (mount === 'icon') {
      btn.classList.add('card-v2-action-icon');
      btn.setAttribute('aria-label', ariaLabel || registered.label || registered.id);
    }
    btn.addEventListener('click', function () { dispatchBridgeAction(registered, ctx, btn); });
    return btn;
  }
  // [结束] 函数 renderActionButton

  // [开始] 函数 renderActions（渲染动作按钮，三动作 + 三挂载点）
  function renderActions(actions, mount, ctx) {
    var list = actions;
    if (!Array.isArray(list)) { list = []; }
    var wrap = makeEl('div', 'card-v2-actions');
    wrap.setAttribute('data-mount', mount || 'footer');
    list.forEach(function (action) {
      var btn = renderActionButton(action, mount, ctx);
      if (btn) { wrap.appendChild(btn); }
    });
    return wrap;
  }
  // [结束] 函数 renderActions

  // [开始] 函数 renderActionRefs（K2 契约：actionRefs 对象数组，按 mount 挂载 inline/footer/icon）
  function renderActionRefs(node, ctx) {
    if (!Array.isArray(node.actionRefs) || node.actionRefs.length === 0) { return null; }
    var inline = [];
    var icon = [];
    var footer = [];
    node.actionRefs.forEach(function (ref) {
      var refId = typeof ref === 'string' ? ref : (isPlainObject(ref) && typeof ref.id === 'string' ? ref.id : null);
      var mount = (isPlainObject(ref) && ref.mount) ? ref.mount : 'inline';
      if (typeof refId !== 'string') { recordUnknown(ctx, 'actionRef 形状不合法'); return; }
      var action = ctx.actionMap.get(refId);
      if (!action) { recordUnknown(ctx, '孤立 actionRef：' + refId); return; }
      if (mount === 'footer') { footer.push(action); return; }
      if (mount === 'icon') { icon.push({ action: action, ariaLabel: (isPlainObject(ref) && ref.ariaLabel) ? ref.ariaLabel : null }); return; }
      inline.push(action);
    });
    if (footer.length) {
      // footer 挂载收集到 ctx.footerActionRefs，由 renderCard 渲染到卡 footer
      ctx.footerActionRefs.push.apply(ctx.footerActionRefs, footer);
    }
    var wrap = makeEl('div', 'card-v2-actions');
    wrap.setAttribute('data-mount', 'inline');
    inline.forEach(function (action) {
      var btn = renderActionButton(action, 'inline', ctx);
      if (btn) { wrap.appendChild(btn); }
    });
    icon.forEach(function (item) {
      var btn = renderActionButton(item.action, 'icon', ctx, item.ariaLabel);
      if (btn) { wrap.appendChild(btn); }
    });
    return wrap.children.length ? wrap : null;
  }
  // [结束] 函数 renderActionRefs

  // [开始] 函数 renderActionConfirmation（A3 消费面：pending_confirmation 状态渲染）
  // 服务端动作审批 L3（web.open 等）先只登记待确认意图（confirmationRequired，无回执）：
  // 宿主（tomorrow.html）拿到待确认状态后调本函数，把被点击的原动作按钮原位替换成确认集群——
  // 「确认打开链接」按钮 + 链接预览（url 为合法 http(s) 时）或说明文字（note）。
  // 渲染器不持有任务 API、绝不直接发请求：点击确认按钮 → opts.onConfirm(cluster)（宿主执行
  // POST stage:'confirm' consent:true 拿 prepared 回执再执行）；未给 onConfirm 时退回派发
  // 'card-v2:action-confirm' 事件（宿主接管）。同一集群点击后禁用按钮，onConfirm 返回
  // thenable 时等它落定再按结果处理（成功由宿主移除集群；失败恢复按钮可重试）。
  function renderActionConfirmation(button, opts) {
    if (!button || !isPlainObject(opts) || !button.parentNode || typeof button.parentNode.replaceChild !== 'function') { return null; }
    var label = typeof opts.label === 'string' && opts.label.trim() ? opts.label.trim() : '确认打开链接';
    var url = typeof opts.url === 'string' && isValidHttpUrl(opts.url) ? opts.url : '';
    var cluster = makeEl('div', 'card-v2-confirm');
    cluster.setAttribute('data-card-v2-confirm', '1');
    if (opts.actionId !== undefined && opts.actionId !== null) { cluster.setAttribute('data-action-id', String(opts.actionId)); }
    if (url) {
      var preview = makeEl('span', 'card-v2-confirm-url', url);
      preview.setAttribute('title', url);
      cluster.appendChild(preview);
    } else {
      var note = makeEl('span', 'card-v2-confirm-note', (typeof opts.note === 'string' && opts.note.trim()) ? opts.note.trim() : '确认后执行这条任务动作');
      cluster.appendChild(note);
    }
    var confirmBtn = makeEl('button', 'card-v2-action is-primary card-v2-confirm-btn');
    confirmBtn.type = 'button';
    confirmBtn.textContent = label;
    confirmBtn.setAttribute('aria-label', label);
    confirmBtn.addEventListener('click', function () {
      if (confirmBtn.disabled) { return; }
      confirmBtn.disabled = true;
      var done = function (ok) {
        /* 成功（回执已记录）时宿主会移除集群；失败恢复按钮允许重试。 */
        if (!ok) { confirmBtn.disabled = false; }
      };
      try {
        if (typeof opts.onConfirm === 'function') {
          var ret = opts.onConfirm(cluster);
          if (ret && typeof ret.then === 'function') {
            ret.then(function (ok) { done(ok !== false); }, function () { done(false); });
          } else {
            done(ret === true); /* 同步返回：true=已消费；false/未返回=恢复按钮防死锁 */
          }
        } else {
          var event = new CustomEvent('card-v2:action-confirm', {
            detail: { actionId: opts.actionId, action: opts.action, payload: opts.payload || {}, url: url, cluster: cluster },
            cancelable: true,
          });
          document.dispatchEvent(event);
          done(false); /* 事件路径不消费集群：恢复按钮，由宿主决定后续 */
        }
      } catch (ignore) { done(false); }
    });
    cluster.appendChild(confirmBtn);
    button.parentNode.replaceChild(cluster, button);
    return cluster;
  }
  // [结束] 函数 renderActionConfirmation

  // [开始] 函数 resolveTaskId（任务 id 来源放宽：hostContext.taskId/targetId → evidence.sources 数组或单对象/{type:'task',id}）
  function resolveTaskId(card, hostContext) {
    if (!isPlainObject(hostContext)) { return null; }
    var direct = hostContext.taskId !== undefined ? hostContext.taskId : hostContext.targetId;
    if (typeof direct === 'string' && direct) { return direct; }
    if (typeof direct === 'number' && Number.isFinite(direct)) { return String(direct); }
    if (!isPlainObject(card.evidence)) { return null; }
    var sources = card.evidence.sources;
    if (isPlainObject(sources) || typeof sources === 'string') { sources = [sources]; } // 兼容单对象/字符串来源
    if (!Array.isArray(sources)) { return null; }
    for (var i = 0; i < sources.length; i++) {
      var source = sources[i];
      if (!isPlainObject(source)) { continue; }
      if (typeof source.taskId === 'string' && source.taskId) { return source.taskId; }
      if (typeof source.taskId === 'number' && Number.isFinite(source.taskId)) { return String(source.taskId); }
      if (source.type === 'task' && typeof source.id === 'string' && source.id) { return source.id; }
      if (typeof source.targetId === 'string' && source.targetId) { return source.targetId; }
    }
    return null;
  }
  // [结束] 函数 resolveTaskId

  // [开始] 函数 feedbackTargetState（P1-5 诊断：hostContext / taskVersion / taskId 三条件分别给出原因）
  // 返回 {target:{taskId,taskVersion}|null, reason:'host_context_missing'|'task_version_missing'|'task_version_invalid'|'task_id_missing'}
  function feedbackTargetState(card, hostContext) {
    if (!isPlainObject(hostContext)) { return { target: null, reason: 'host_context_missing' }; }
    var version = hostContext.taskVersion;
    if (version === undefined || version === null) { return { target: null, reason: 'task_version_missing' }; }
    var validVersion = (typeof version === 'number' && Number.isFinite(version)) || (typeof version === 'string' && version.length > 0);
    if (!validVersion) { return { target: null, reason: 'task_version_invalid' }; }
    var taskId = resolveTaskId(card, hostContext);
    if (!taskId) { return { target: null, reason: 'task_id_missing' }; }
    return { target: { taskId: taskId, taskVersion: version }, reason: '' };
  }
  // [结束] 函数 feedbackTargetState

  // [开始] 函数 feedbackTarget（兼容旧调用：启用时返回 target，否则 null）
  function feedbackTarget(card, hostContext) {
    return feedbackTargetState(card, hostContext).target;
  }
  // [结束] 函数 feedbackTarget

  // [开始] 函数 feedbackDisabledText（按原因给出可操作提示，不再一律“版本未知”）
  function feedbackDisabledText(reason) {
    if (reason === 'host_context_missing') { return '未提供 hostContext：反馈已禁用（宿主需传 hostContext.taskId + taskVersion）'; }
    if (reason === 'task_version_missing') { return '版本未知：反馈已禁用（宿主需传 hostContext.taskVersion）'; }
    if (reason === 'task_version_invalid') { return '任务版本不合法：反馈已禁用（需 number 或非空字符串）'; }
    if (reason === 'task_id_missing') { return '缺少任务 id：反馈已禁用（宿主需传 hostContext.taskId，或卡片 evidence.sources 携带 taskId）'; }
    return '反馈已禁用：缺少宿主上下文';
  }
  // [结束] 函数 feedbackDisabledText

  // [开始] 函数 newOperationId（客户端唯一 operationId，每次提交生成）
  function newOperationId() {
    return 'cardfb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  // [结束] 函数 newOperationId

  // [开始] task-120 P2-1 / task-123：operationId 异常恢复工具（同 operationId 幂等重放 + 独立 recover，不依赖管理队列/开关）
  // task-123：过期 pending 加载即过滤并清理；内存按 owner 隔离；切号/退出清理对应 pending（含本地存储键）。
  var CARD_FEEDBACK_PENDING_KEY = 'tm-card-feedback-pending-v1';
  var CARD_FEEDBACK_PENDING_TTL_MS = 2 * 60 * 60 * 1000; // pending 可能含偏好文本：由 24h 缩短为 2h；成功/4xx 立即清
  var CARD_FEEDBACK_PENDING_CLOCK_SKEW_MS = 5 * 60 * 1000;
  var cardFeedbackPendingMemory = Object.create(null); // owner -> { intentKey: row }
  var cardFeedbackPendingOwner = null;
  function currentFeedbackOwner() {
    try { if (typeof localStorage !== 'undefined') { return String(localStorage.getItem('tm-owner') || ''); } } catch (e) {}
    return '';
  }
  function pendingFeedbackStorageKey(owner) { return CARD_FEEDBACK_PENDING_KEY + (owner ? '.' + owner : ''); }
  function pendingRowIsFresh(row, now) {
    return !!(row && typeof row.operationId === 'string' && row.operationId && Number.isFinite(row.at) && row.at <= now + CARD_FEEDBACK_PENDING_CLOCK_SKEW_MS && now - row.at <= CARD_FEEDBACK_PENDING_TTL_MS);
  }
  function writePendingStore(owner, map) {
    try {
      if (typeof localStorage !== 'undefined') {
        if (Object.keys(map || {}).length) { localStorage.setItem(pendingFeedbackStorageKey(owner), JSON.stringify(map)); }
        else { localStorage.removeItem(pendingFeedbackStorageKey(owner)); }
      }
    } catch (e) { /* 配额/隐私模式：内存 pending 仍用于本页重试恢复 */ }
  }
  function pruneForeignPendingStorage(owner) {
    try {
      if (typeof localStorage === 'undefined') { return; }
      var known = Object.keys(cardFeedbackPendingMemory).filter(function (k) { return k !== owner; });
      if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
        var drop = [];
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (typeof k !== 'string' || k.indexOf(CARD_FEEDBACK_PENDING_KEY) !== 0) { continue; }
          var suffix = k === CARD_FEEDBACK_PENDING_KEY ? '' : (k.charAt(CARD_FEEDBACK_PENDING_KEY.length) === '.' ? k.slice(CARD_FEEDBACK_PENDING_KEY.length + 1) : null);
          if (suffix !== null && suffix !== owner) { drop.push(k); }
        }
        drop.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
      }
      known.forEach(function (k) { try { localStorage.removeItem(pendingFeedbackStorageKey(k)); } catch (e) {} });
    } catch (e) { /* 清理失败不阻塞反馈；owner 后缀隔离仍保证当前账号不读取其它账号键 */ }
  }
  function purgePendingForOwner(owner) {
    var who = String(owner || '');
    try { delete cardFeedbackPendingMemory[who]; } catch (e) { cardFeedbackPendingMemory[who] = undefined; }
    try { if (typeof localStorage !== 'undefined') { localStorage.removeItem(pendingFeedbackStorageKey(who)); } } catch (e) {}
  }
  function clearAllPendingMemory() {
    Object.keys(cardFeedbackPendingMemory).forEach(function (k) { delete cardFeedbackPendingMemory[k]; });
  }
  function syncPendingOwner() {
    var owner = currentFeedbackOwner();
    if (cardFeedbackPendingOwner === null) {
      cardFeedbackPendingOwner = owner;
      pruneForeignPendingStorage(owner);
      return owner;
    }
    if (owner !== cardFeedbackPendingOwner) {
      var previous = cardFeedbackPendingOwner;
      cardFeedbackPendingOwner = owner;
      purgePendingForOwner(previous);
      pruneForeignPendingStorage(owner);
    }
    return owner;
  }
  function handlePendingStorageEvent(event) {
    try {
      if (!event) { return; }
      if (event.key === null) { clearAllPendingMemory(); cardFeedbackPendingOwner = currentFeedbackOwner(); return; }
      if (event.key === 'tm-owner') { syncPendingOwner(); return; }
      if (typeof event.key === 'string' && event.key.indexOf(CARD_FEEDBACK_PENDING_KEY) === 0) {
        syncPendingOwner();
        var suffix = event.key === CARD_FEEDBACK_PENDING_KEY ? '' : (event.key.charAt(CARD_FEEDBACK_PENDING_KEY.length) === '.' ? event.key.slice(CARD_FEEDBACK_PENDING_KEY.length + 1) : null);
        if (suffix !== null) {
          // 其它标签页改写/删除 pending：丢弃本页该 owner 的内存缓存，下次从当前本地存储读（不读取其它 owner）。
          delete cardFeedbackPendingMemory[suffix];
        }
      }
    } catch (e) {}
  }
  function handlePendingPageLeave() {
    try { syncPendingOwner(); } catch (e) {}
  }
  function installPendingFeedbackGuards() {
    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('storage', handlePendingStorageEvent);
        window.addEventListener('pagehide', handlePendingPageLeave);
        window.addEventListener('beforeunload', handlePendingPageLeave);
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', function () { try { if (!document.hidden) { syncPendingOwner(); } } catch (e) {} });
      }
    } catch (e) { /* 非浏览器/受限环境：仍靠每次 load/save 的 owner 同步与过滤 */ }
    // 首次加载立即按当前 tm-owner 对齐：清理其它账号遗留的 pending 存储键（登录页切换后旧键不留给新账号）。
    try { syncPendingOwner(); } catch (e) {}
  }
  function loadPendingFeedback(owner) {
    var who = owner === undefined ? syncPendingOwner() : String(owner || '');
    var now = Date.now();
    var rawRows = {}; var hadStorage = false; var storageDirty = false;
    try {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem(pendingFeedbackStorageKey(who));
        if (raw !== null) {
          hadStorage = true;
          try {
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { Object.keys(parsed).forEach(function (k) { rawRows[k] = parsed[k]; }); }
            else { storageDirty = true; }
          } catch (e) { storageDirty = true; }
        }
      }
    } catch (e) { /* 本机存储不可用则只用内存 pending */ }
    var memoryRows = cardFeedbackPendingMemory[who] || {};
    var merged = {};
    Object.keys(rawRows).forEach(function (k) { merged[k] = rawRows[k]; });
    Object.keys(memoryRows).forEach(function (k) { merged[k] = memoryRows[k]; });
    var clean = {};
    Object.keys(merged).forEach(function (k) {
      var row = merged[k];
      if (pendingRowIsFresh(row, now)) { clean[k] = row; }
      else { storageDirty = true; } // 过期/非法记录：加载即过滤，并在下方回写清理
    });
    cardFeedbackPendingMemory[who] = clean;
    if (storageDirty || (hadStorage && Object.keys(clean).length !== Object.keys(rawRows).length)) {
      writePendingStore(who, clean);
    }
    return clean;
  }
  function savePendingFeedback(map, owner) {
    var who = owner === undefined ? syncPendingOwner() : String(owner || '');
    // 若请求在途期间已切号/退出：不回写旧 owner 的 pending，避免把旧账号记录重新落盘。
    if (who !== currentFeedbackOwner()) { return; }
    var now = Date.now();
    var clean = {};
    Object.keys(map || {}).forEach(function (k) { var row = map[k]; if (pendingRowIsFresh(row, now)) { clean[k] = row; } });
    cardFeedbackPendingMemory[who] = clean;
    writePendingStore(who, clean);
  }
  function rememberPendingFeedback(key, row, owner) {
    var who = owner === undefined ? syncPendingOwner() : String(owner || '');
    var map = loadPendingFeedback(who);
    map[key] = row;
    savePendingFeedback(map, who);
  }
  function forgetPendingFeedback(key, owner) {
    var who = owner === undefined ? syncPendingOwner() : String(owner || '');
    var map = loadPendingFeedback(who);
    if (Object.prototype.hasOwnProperty.call(map, key)) { delete map[key]; savePendingFeedback(map, who); }
  }
  function feedbackIntentKey(intent) {
    if (!intent || !intent.action) { return ''; }
    var text = intent.action === 'adjust' && intent.content && typeof intent.content.text === 'string' ? intent.content.text : '';
    return [intent.action, intent.targetType || 'task', intent.targetId, intent.targetVersion, text].join('|');
  }
  function sameFeedbackIntent(op, intent) {
    if (!op || !op.input || !intent) { return false; }
    var i = op.input;
    if (i.action !== intent.action) { return false; }
    if ((i.targetType || 'task') !== (intent.targetType || 'task')) { return false; }
    if (i.targetId !== intent.targetId || i.targetVersion !== intent.targetVersion) { return false; }
    if (i.action === 'adjust') { return !!(i.content && intent.content && i.content.text === intent.content.text); }
    return true;
  }
  function appliedFeedbackEnvelope(op, state) {
    var data = { ok: true, object: 'card-feedback', operationStatus: 'applied', action: op.input.action, operationId: op.operationId, feedbackId: op.feedbackId || null, operation: op, recovered: true };
    if (op.input.action === 'adjust' && state && state.data) { data.snapshot = state.data.snapshot; data.preferenceText = state.data.preferenceText; data.capabilities = state.data.capabilities; }
    return { ok: true, status: 200, data: data };
  }
  installPendingFeedbackGuards();
  // [结束] task-120 P2-1 工具

  // [开始] 函数 notifyHost（把受理/完成/失败真实状态交还宿主；回调异常不影响渲染）
  function notifyHost(ctx, payload) {
    if (ctx.hostContext && typeof ctx.hostContext.onFeedback === 'function') {
      try { ctx.hostContext.onFeedback(payload); } catch (e) { /* 宿主回调异常忽略 */ }
    }
  }
  // [结束] 函数 notifyHost

  // [开始] 函数 markFeedback（反馈状态提示：普通灰字 / 失败红字，不隐藏）
  function markFeedback(ctx, text, isError) {
    if (ctx.feedbackNoteEl) {
      ctx.feedbackNoteEl.textContent = text;
      ctx.feedbackNoteEl.hidden = false;
      if (isError) { ctx.feedbackNoteEl.classList.add('is-error'); } else { ctx.feedbackNoteEl.classList.remove('is-error'); }
    }
  }
  // [结束] 函数 markFeedback

  // [开始] 函数 feedbackFailureText（错误码 → 明确文案，不装成功）
  function feedbackFailureText(result) {
    if (result && result.status === 0) { return '网络不可用，反馈未提交（' + (result.error || 'network_error') + '）'; }
    if (result && result.status === 401) { return '未登录或会话失效，反馈未提交'; }
    var code = result && result.data && result.data.code ? result.data.code : '';
    if (code === 'consent_required') { return '需要先允许「偏好编辑」授权，调整未提交'; }
    if (code === 'capability_denied') { return '缺少偏好编辑授权（可能已被撤销），调整未生效'; }
    if (code === 'capability_revoked') { return '偏好编辑授权已被撤销，请先在管理设置恢复授权后再调整'; }
    if (code === 'version_conflict') { return '内容或偏好版本已变化，请刷新后重试（本次未生效）'; }
    if (code === 'target_version_unavailable') { return '任务版本缺失或不可用，请刷新后重试（本次未生效）'; }
    if (code === 'unsupported_target' || code === 'target_not_found') { return '目标任务不可用，反馈未提交'; }
    if (code === 'invalid_content') { return '调整文本不合法（需 1–500 字，服务端拒绝），反馈未提交'; }
    if (code === 'operation_conflict') { return '同一 operationId 载荷冲突，反馈未提交'; }
    if (result && result.status === 404) { return '反馈入口不可用或目标不存在（HTTP 404），反馈未提交'; }
    if (code) { return '反馈失败：' + code + '（未生效）'; }
    return '反馈失败：HTTP ' + (result ? result.status : 'unknown') + '（未生效）';
  }
  // [结束] 函数 feedbackFailureText

  // [开始] 函数 postFeedback（task-115：report/useful/not_interested/adjust 统一走独立用户入口 POST /api/tomorrow/feedback/card；
  //   task-120 P2-1：异常/超时/重试按同 operationId 恢复，独立调用 card-feedback 的 recover 动作，不依赖管理队列/开关）
  async function postFeedback(action, extra, ctx, button) {
    var target = ctx.reportTarget;
    if (!target) {
      var reason = (ctx.reportTargetState && ctx.reportTargetState.reason) || 'host_context_missing';
      markFeedback(ctx, feedbackDisabledText(reason) + '，未提交', true);
      notifyHost(ctx, { action: action, accepted: false, done: false, reason: reason });
      return false;
    }
    // task-123：捕获本次点击所属 owner；pending 内存/本地存储均按 owner 隔离，切号/退出后旧 owner 记录不参与本次恢复。
    var pendingOwner = syncPendingOwner();
    var baseLabel = button ? (button.getAttribute('data-label') || button.textContent) : '';
    if (button) { button.disabled = true; button.textContent = '提交中…'; }
    markFeedback(ctx, '', false);
    function restore() {
      if (button) { button.disabled = false; button.textContent = baseLabel; button.removeAttribute('data-consent'); }
    }
    function fail(result) {
      markFeedback(ctx, feedbackFailureText(result), true);
      restore();
      notifyHost(ctx, { action: action, accepted: false, done: false, status: result ? result.status : 0, code: result && result.data && result.data.code ? result.data.code : null });
      return false;
    }
    async function handleResult(result, body) {
      if (!result || !result.ok) { return fail(result); }
      var data = result.data || {};
      var applied = data.operationStatus === 'applied';
      var queued = data.operationStatus === 'queued' || result.status === 202;
      var statusText;
      if (applied) { statusText = '已生效（applied）'; }
      else if (queued) { statusText = '已受理（queued），尚未完成——202 不等于已生效，可稍后重试'; }
      else { statusText = '接口已响应，尚未确认生效，请刷新核对'; }
      markFeedback(ctx, statusText, !applied);
      if (button) {
        if (applied) { button.textContent = '已生效'; }
        else { button.disabled = false; button.textContent = '重试确认'; }
        button.removeAttribute('data-consent');
      }
      if (data.snapshot) { ctx.manageSnapshot = data.snapshot; }
      notifyHost(ctx, { action: action, operationId: body.operationId, accepted: true, done: applied, status: applied ? 'applied' : (queued ? 'queued' : 'pending'), feedbackId: data.feedbackId || null, recovered: data.recovered === true });
      return applied;
    }
    // adjust 文本先校验，避免无效输入触发恢复/网络请求
    var adjustText = null;
    if (action === 'adjust') {
      var rawText = extra && extra.text !== undefined ? String(extra.text) : '';
      adjustText = rawText.trim();
      var chars = Array.from(adjustText).length;
      if (!chars || chars > ADJUST_MAX_LENGTH) {
        markFeedback(ctx, '调整文本需 1–' + ADJUST_MAX_LENGTH + ' 字，未提交', true);
        restore();
        return false;
      }
    }
    // 每次提交先取最新快照/授权状态/本人操作（含 queued）：开态/关态都由服务端决定是否用 CAS；前端不猜开关值。
    var state = await apiCardFeedback('GET');
    if (!state.ok || !state.data || !state.data.snapshot) { return fail(state); }
    // P2-1：先独立恢复本人遗留的 queued 卡片操作（走 card-feedback 的 recover 动作，不依赖 manage/recover 或管理开关）。
    var queuedBefore = (Array.isArray(state.data.operations) ? state.data.operations : []).filter(function (op) { return op && op.status === 'queued' && op.input; });
    var recoveryResults = {};
    for (var qi = 0; qi < queuedBefore.length; qi++) {
      var qid = queuedBefore[qi].operationId;
      recoveryResults[qid] = await apiCardFeedback('POST', { action: 'recover', operationId: qid });
    }
    if (queuedBefore.length) {
      state = await apiCardFeedback('GET');
      if (!state.ok || !state.data || !state.data.snapshot) { return fail(state); }
    }
    ctx.manageSnapshot = state.data.snapshot;
    var capabilities = Array.isArray(state.data.capabilities) ? state.data.capabilities : [];
    var editCap = capabilities.filter(function (capability) { return capability && capability.capabilityId === 'preferences.edit'; })[0];
    var ops = Array.isArray(state.data.operations) ? state.data.operations : [];
    var intent = { action: action, targetType: 'task', targetId: target.taskId, targetVersion: target.taskVersion };
    if (action === 'adjust') { intent.content = { text: adjustText }; }
    var intentKey = feedbackIntentKey(intent);
    function findOp(operationId) {
      for (var i = 0; i < ops.length; i++) { if (ops[i] && ops[i].operationId === operationId) { return ops[i]; } }
      return null;
    }
    var pendingMap = loadPendingFeedback(pendingOwner);
    var pending = pendingMap[intentKey] || null;
    // 1) 本次点击前 queued、经恢复已 applied 的同意图操作：直接回读，不重复落库/计学习信号。
    var sweptMatch = null;
    for (var si = 0; si < queuedBefore.length; si++) {
      if (!sameFeedbackIntent(queuedBefore[si], intent)) { continue; }
      var afterSweep = findOp(queuedBefore[si].operationId);
      if (afterSweep && afterSweep.status === 'applied') { sweptMatch = afterSweep; break; }
    }
    if (sweptMatch) {
      forgetPendingFeedback(intentKey, pendingOwner);
      return handleResult(appliedFeedbackEnvelope(sweptMatch, state), { action: action, operationId: sweptMatch.operationId });
    }
    // 2) 同意图 queued 操作恢复未成功（瞬时存储故障/版本冲突等）：如实交还结果，不重复新建。
    for (var ri = 0; ri < queuedBefore.length; ri++) {
      if (!sameFeedbackIntent(queuedBefore[ri], intent)) { continue; }
      var afterRetry = findOp(queuedBefore[ri].operationId);
      if (!afterRetry) { continue; }
      if (afterRetry.status === 'queued') {
        var rr = recoveryResults[queuedBefore[ri].operationId] || await apiCardFeedback('POST', { action: 'recover', operationId: queuedBefore[ri].operationId });
        return handleResult(rr, { action: action, operationId: afterRetry.operationId });
      }
      if (afterRetry.status !== 'applied' && recoveryResults[queuedBefore[ri].operationId]) {
        return handleResult(recoveryResults[queuedBefore[ri].operationId], { action: action, operationId: afterRetry.operationId });
      }
    }
    // 3) 本机 pending 记录（前一次请求超时/断网/5xx 或 202 queued，响应不确定）：命中同一 operationId 恢复，不生成新 ID。
    if (pending && pending.operationId) {
      var pendingOp = findOp(pending.operationId);
      if (pendingOp && pendingOp.status === 'applied') {
        forgetPendingFeedback(intentKey, pendingOwner);
        return handleResult(appliedFeedbackEnvelope(pendingOp, state), { action: action, operationId: pendingOp.operationId });
      }
      if (pendingOp && pendingOp.status === 'queued') {
        var rec = recoveryResults[pendingOp.operationId] || await apiCardFeedback('POST', { action: 'recover', operationId: pendingOp.operationId });
        var recApplied = !!(rec && rec.ok && rec.data && rec.data.operationStatus === 'applied');
        if (recApplied || (rec && rec.status >= 400 && rec.status < 500)) { forgetPendingFeedback(intentKey, pendingOwner); }
        return handleResult(rec, { action: action, operationId: pendingOp.operationId });
      }
      if (pendingOp) {
        // 待恢复操作已终态但非 applied（失败）：清掉 pending，按当前最新状态重新提交本次点击。
        forgetPendingFeedback(intentKey, pendingOwner);
        pending = null;
      } else if (pending.request) {
        // GET 未看到该 operationId：可能上次请求未达服务端。用同一 operationId 重放原载荷；
        // 服务端同 operationId 同载荷幂等，若其实已落库会直接回放 applied，不会重复落反馈。
        var replayRes = await apiCardFeedback('POST', pending.request);
        if (replayRes && replayRes.ok) {
          var replayApplied = !!(replayRes.data && replayRes.data.operationStatus === 'applied');
          if (replayApplied || replayRes.status === 202) {
            if (replayApplied) { forgetPendingFeedback(intentKey, pendingOwner); }
            return handleResult(replayRes, { action: action, operationId: pending.operationId });
          }
        }
        if (replayRes && replayRes.status === 409 && replayRes.data && replayRes.data.code === 'version_conflict') {
          // 旧快照确定未生效：清 pending，走下面按最新快照生成新 operationId。
          forgetPendingFeedback(intentKey, pendingOwner);
        } else {
          if (replayRes && replayRes.status >= 400 && replayRes.status < 500) { forgetPendingFeedback(intentKey, pendingOwner); }
          return handleResult(replayRes, { action: action, operationId: pending.operationId });
        }
      } else {
        forgetPendingFeedback(intentKey, pendingOwner);
      }
    }
    // 4) 新建操作（新 operationId）；adjust 在此才做授权/同意与最新快照 CAS。
    var body = {
      action: action,
      operationId: newOperationId(),
      targetType: 'task',
      targetId: target.taskId,
      targetVersion: target.taskVersion
    };
    if (action === 'adjust') {
      if (!editCap || editCap.state !== 'granted') {
        if (editCap && editCap.state === 'revoked') {
          markFeedback(ctx, '偏好编辑授权已被撤销，调整未生效（未提交）', true);
          restore();
          notifyHost(ctx, { action: action, accepted: false, done: false, status: 403, code: 'capability_revoked' });
          return false;
        }
        if (!extra || extra.consent !== true) {
          markFeedback(ctx, '「调整」会把说明保存为你的偏好，需要你允许「偏好编辑」：请再点一次「允许并提交」', false);
          if (button) { button.disabled = false; button.textContent = '允许并提交'; button.setAttribute('data-consent', '1'); }
          notifyHost(ctx, { action: action, accepted: false, done: false, status: 0, code: 'consent_required' });
          return false;
        }
        // 显式同意：只为本人授予 preferences.edit（self scope）；被撤销的授权不能自助恢复，上面已拦截。
        var authBody = {
          action: 'authorize-preferences',
          consent: true,
          operationId: newOperationId(),
          expectedVersion: state.data.snapshot.version,
          expectedHash: state.data.snapshot.contentHash,
          expectedCapabilityVersion: (editCap && editCap.version) || 0
        };
        var auth = await apiCardFeedback('POST', authBody);
        if (!auth.ok) { return fail(auth); }
        state = await apiCardFeedback('GET');
        if (!state.ok || !state.data || !state.data.snapshot) { return fail(state); }
        ctx.manageSnapshot = state.data.snapshot;
        var caps2 = Array.isArray(state.data.capabilities) ? state.data.capabilities : [];
        editCap = caps2.filter(function (capability) { return capability && capability.capabilityId === 'preferences.edit'; })[0];
        if (!editCap || editCap.state !== 'granted') {
          markFeedback(ctx, '偏好编辑授权未生效，调整未提交', true);
          restore();
          notifyHost(ctx, { action: action, accepted: false, done: false, status: 403, code: 'capability_denied' });
          return false;
        }
      }
      body.content = { text: adjustText };
      body.expectedVersion = state.data.snapshot.version;
      body.expectedHash = state.data.snapshot.contentHash;
    }
    // 先记 pending 再发：响应丢失/超时/5xx 时下次点击按同一 operationId 恢复；确定成功或 4xx 后清理。
    rememberPendingFeedback(intentKey, { operationId: body.operationId, request: JSON.parse(JSON.stringify(body)), at: Date.now() }, pendingOwner);
    var result = await apiCardFeedback('POST', body);
    if (result && ((result.ok && result.data && result.data.operationStatus === 'applied') || (result.status >= 400 && result.status < 500))) { forgetPendingFeedback(intentKey, pendingOwner); }
    return handleResult(result, body);
  }
  // [结束] 函数 postFeedback

  // [开始] 函数 renderFeedback（四类反馈按钮；走独立用户反馈入口，版本未知时全部灰掉并提示）
  function renderFeedback(card, ctx) {
    var wrap = makeEl('div', 'card-v2-feedback');
    var note = makeEl('p', 'card-v2-feedback-note', '');
    note.hidden = true;
    ctx.feedbackNoteEl = note;
    var labels = { useful: '有用', not_interested: '不感兴趣', adjust: '调整', report: '反馈问题' };
    var actions = { useful: 'useful', not_interested: 'not-interested', adjust: 'adjust', report: 'report' };
    var disabled = !ctx.reportTarget;
    var disabledReason = (ctx.reportTargetState && ctx.reportTargetState.reason) || 'host_context_missing';
    FEEDBACK_KINDS.forEach(function (kind) {
      var btn = makeEl('button', 'card-v2-feedback-btn', labels[kind]);
      btn.type = 'button';
      btn.setAttribute('data-feedback', kind);
      btn.setAttribute('data-label', labels[kind]);
      if (disabled) {
        btn.disabled = true;
        btn.setAttribute('aria-disabled', 'true');
        btn.title = feedbackDisabledText(disabledReason);
      }
      if (kind === 'useful' || kind === 'not_interested') {
        btn.addEventListener('click', function () { if (!disabled) { postFeedback(actions[kind], null, ctx, btn); } });
      } else if (kind === 'adjust') {
        btn.addEventListener('click', function () {
          if (disabled) { return; }
          var form = makeEl('div', 'card-v2-feedback-form');
          var input = document.createElement('textarea');
          input.className = 'card-v2-feedback-input';
          input.maxLength = ADJUST_MAX_LENGTH;
          input.rows = 2;
          input.placeholder = '说明希望如何调整（1–' + ADJUST_MAX_LENGTH + ' 字）';
          var quick = makeEl('div', 'card-v2-actions');
          var submit = makeEl('button', 'card-v2-feedback-btn', '提交调整');
          submit.type = 'button';
          function resetAdjustConsent() {
            if (submit.getAttribute('data-consent') === '1') { submit.removeAttribute('data-consent'); submit.textContent = '提交调整'; }
          }
          [['继续跟进', '保持当前方向继续跟进'], ['优先展示', '这类内容优先展示']].forEach(function (pair) {
            var opt = makeEl('button', 'card-v2-feedback-btn', pair[0]);
            opt.type = 'button';
            opt.addEventListener('click', function () { input.value = pair[1]; input.focus(); resetAdjustConsent(); });
            quick.appendChild(opt);
          });
          input.addEventListener('input', resetAdjustConsent);
          submit.addEventListener('click', function () {
            var text = input.value.trim();
            if (!text) { markFeedback(ctx, '调整文本不能为空，未提交', true); input.focus(); return; }
            if (Array.from(text).length > ADJUST_MAX_LENGTH) { markFeedback(ctx, '调整文本超过 ' + ADJUST_MAX_LENGTH + ' 字，未提交', true); return; }
            // 首次提交未授权时只提示并切换为「允许并提交」；用户再次明确点击才带 consent=true 授予本人偏好编辑。
            var consent = submit.getAttribute('data-consent') === '1';
            postFeedback('adjust', { text: text, consent: consent }, ctx, submit);
          });
          form.appendChild(quick);
          form.appendChild(input);
          form.appendChild(submit);
          wrap.appendChild(form);
        });
      } else if (kind === 'report') {
        btn.addEventListener('click', function () { if (!disabled) { postFeedback('report', null, ctx, btn); } });
      }
      wrap.appendChild(btn);
    });
    if (disabled) {
      note.hidden = false;
      note.textContent = feedbackDisabledText(disabledReason);
    }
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
        // K6 契约：displayTime 优先；at 是机器 ISO 时间戳，缺 displayTime 时格式化显示（旧 time 字段兼容）
        var label = '';
        if (isPlainObject(item) && typeof item.displayTime === 'string' && item.displayTime) { label = item.displayTime; }
        else if (isPlainObject(item) && typeof item.at === 'string' && isValidIsoWithZone(item.at)) { label = new Date(item.at).toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit' }); }
        else if (isPlainObject(item) && typeof item.time === 'string') { label = item.time; }
        if (label) { li.appendChild(makeEl('time', '', label)); }
        li.appendChild(document.createTextNode(isPlainObject(item) ? (item.text || '') : String(item || '')));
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

  // [开始] 函数 chartColor（tone 色板名 → CSS 变量；默认品牌色）
  function chartColor(tone) {
    return (tone && ACCENTS.indexOf(tone) !== -1) ? 'var(--cv-accent-' + tone + ')' : 'var(--cv-brand)';
  }
  // [结束] 函数 chartColor

  // [开始] 函数 svgEl（受控命名空间 SVG 元素）
  function svgEl(tag, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') { el.textContent = String(attrs[k]); }
        else { el.setAttribute(k, String(attrs[k])); }
      });
    }
    return el;
  }
  // [结束] 函数 svgEl

  // [开始] 函数 normalizeChartSeries（K1 契约 series [{label, points, tone?}] → [{label, values, tone}]；兼容旧数值数组）
  function normalizeChartSeries(node, ctx) {
    var raw = Array.isArray(node.series) ? node.series : [];
    // 旧形状兼容：series 本身是数值数组（仅旧 sparkline 数据）
    if (raw.length && typeof raw[0] === 'number') {
      return [{ label: '', values: raw.filter(function (v) { return typeof v === 'number' && isFinite(v); }), tone: '' }];
    }
    var out = [];
    raw.forEach(function (s) {
      if (!isPlainObject(s) || !Array.isArray(s.points)) { return; }
      var values = [];
      s.points.forEach(function (p) {
        if (typeof p === 'number' && isFinite(p)) { values.push(p); }
        else if (isPlainObject(p) && typeof p.y === 'number' && isFinite(p.y)) { values.push(p.y); }
        else if (isPlainObject(p) && typeof p.start === 'number' && typeof p.end === 'number' && isFinite(p.start) && isFinite(p.end)) { values.push(p.end - p.start); }
      });
      if (values.length) { out.push({ label: s.label || '', values: values, tone: s.tone || '' }); }
    });
    if (out.length === 0) { recordUnknown(ctx, '图表无可渲染数据点'); }
    return out;
  }
  // [结束] 函数 normalizeChartSeries

  // [开始] 函数 chartExtent（全部系列的 min/max）
  function chartExtent(seriesList) {
    var min = Infinity;
    var max = -Infinity;
    seriesList.forEach(function (s) {
      s.values.forEach(function (v) {
        if (v < min) { min = v; }
        if (v > max) { max = v; }
      });
    });
    if (!isFinite(min) || !isFinite(max)) { return { min: 0, max: 1 }; }
    if (min === max) { max = min + 1; }
    return { min: min, max: max };
  }
  // [结束] 函数 chartExtent

  // [开始] 函数 renderChartWrap（受控图表容器：role img + aria-label）
  function renderChartWrap(node) {
    var wrap = makeEl('div', 'card-v2-chart');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', node.ariaLabel || '图表');
    return wrap;
  }
  // [结束] 函数 renderChartWrap

  // [开始] 函数 renderChartPlaceholder（实现不了/数据不可用 → 受控占位，不整卡拒绝）
  function renderChartPlaceholder(node, ctx, reason) {
    if (reason) { recordUnknown(ctx, '图表 ' + (node.kind || '') + '：' + reason); }
    var el = makeEl('div', 'card-v2-chart-placeholder', (node.ariaLabel || '图表') + '（受控占位）');
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', node.ariaLabel || '图表');
    return el;
  }
  // [结束] 函数 renderChartPlaceholder

  // [开始] 函数 renderSparkline（K1 契约：series[{label, points}]，取 points 值画竖条）
  function renderSparkline(node, ctx) {
    var series = normalizeChartSeries(node, ctx);
    if (!series.length) { return renderChartPlaceholder(node, ctx, '迷你折线无可渲染数据'); }
    var values = [];
    series.forEach(function (s) { values = values.concat(s.values); });
    if (values.length > MAX_CHART_POINTS) { recordUnknown(ctx, '图表数据点超限：' + values.length); return null; }
    var extent = chartExtent(series);
    var wrap = makeEl('div', 'card-v2-sparkline');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', node.ariaLabel || '趋势图');
    values.forEach(function (value) {
      var bar = makeEl('div', 'card-v2-spark-bar');
      var height = Math.round(((value - extent.min) / (extent.max - extent.min)) * 100);
      bar.style.height = Math.max(4, Math.min(100, height)) + '%';
      wrap.appendChild(bar);
    });
    return wrap;
  }
  // [结束] 函数 renderSparkline

  // [开始] 函数 renderLineChart（line / route：SVG 折线；route 用虚线 + 端点圆）
  function renderLineChart(node, ctx, isRoute) {
    var series = normalizeChartSeries(node, ctx);
    if (!series.length) { return renderChartPlaceholder(node, ctx, '折线无可渲染数据'); }
    var extent = chartExtent(series);
    var wrap = renderChartWrap(node);
    var svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
    series.forEach(function (s) {
      var n = s.values.length;
      var points = s.values.map(function (v, i) {
        var x = n === 1 ? 50 : Math.round((i / (n - 1)) * 100);
        var y = Math.max(4, Math.min(96, Math.round(100 - ((v - extent.min) / (extent.max - extent.min)) * 92) - 4));
        return x + ',' + y;
      });
      var attrs = {
        points: points.join(' '), fill: 'none', stroke: chartColor(s.tone),
        'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: '0.95'
      };
      if (isRoute) { attrs['stroke-width'] = '2.5'; attrs['stroke-dasharray'] = '4 3'; }
      svg.appendChild(svgEl('polyline', attrs));
      if (isRoute) {
        s.values.forEach(function (v, i) {
          var x = n === 1 ? 50 : Math.round((i / (n - 1)) * 100);
          var y = Math.max(4, Math.min(96, Math.round(100 - ((v - extent.min) / (extent.max - extent.min)) * 92) - 4));
          svg.appendChild(svgEl('circle', { cx: x, cy: y, r: 2.5, fill: chartColor(s.tone) }));
        });
      }
    });
    wrap.appendChild(svg);
    return wrap;
  }
  // [结束] 函数 renderLineChart

  // [开始] 函数 renderBarChart（bar：每系列一组竖条）
  function renderBarChart(node, ctx) {
    var series = normalizeChartSeries(node, ctx);
    if (!series.length) { return renderChartPlaceholder(node, ctx, '柱状无可渲染数据'); }
    var extent = chartExtent(series);
    var wrap = renderChartWrap(node);
    var svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
    var groups = Math.max.apply(null, series.map(function (s) { return s.values.length; }));
    var slot = groups === 0 ? 1 : 100 / groups;
    var width = Math.max(1.5, (slot / Math.max(1, series.length)) * 0.7);
    series.forEach(function (s, si) {
      s.values.forEach(function (v, i) {
        var h = Math.max(2, Math.round(((v - extent.min) / (extent.max - extent.min)) * 92));
        var x = Math.round(i * slot + (slot - width * series.length) / 2 + si * width);
        svg.appendChild(svgEl('rect', { x: x, y: 100 - h, width: width, height: h, fill: chartColor(s.tone), rx: 1.5, opacity: '0.95' }));
      });
    });
    wrap.appendChild(svg);
    return wrap;
  }
  // [结束] 函数 renderBarChart

  // [开始] 函数 renderStackedChart（stacked：每索引位置多系列堆叠）
  function renderStackedChart(node, ctx) {
    var series = normalizeChartSeries(node, ctx);
    if (!series.length) { return renderChartPlaceholder(node, ctx, '堆叠无可渲染数据'); }
    var wrap = renderChartWrap(node);
    var svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
    var groups = Math.max.apply(null, series.map(function (s) { return s.values.length; }));
    var totals = [];
    for (var i = 0; i < groups; i++) {
      var sum = 0;
      series.forEach(function (s) { if (typeof s.values[i] === 'number') { sum += Math.abs(s.values[i]); } });
      totals.push(sum);
    }
    var maxTotal = Math.max.apply(null, totals.concat([1]));
    var slot = groups === 0 ? 1 : 100 / groups;
    var width = Math.max(1.5, slot * 0.7);
    series.forEach(function (s) {
      var acc = 0;
      s.values.forEach(function (v, i) {
        var h = Math.round((Math.abs(v) / maxTotal) * 92);
        if (h <= 0) { return; }
        var x = Math.round(i * slot + (slot - width) / 2);
        svg.appendChild(svgEl('rect', { x: x, y: 100 - acc - h, width: width, height: h, fill: chartColor(s.tone), opacity: '0.95' }));
        acc += h;
      });
    });
    wrap.appendChild(svg);
    return wrap;
  }
  // [结束] 函数 renderStackedChart

  // [开始] 函数 renderDotsChart（dots：每系列散点）
  function renderDotsChart(node, ctx) {
    var series = normalizeChartSeries(node, ctx);
    if (!series.length) { return renderChartPlaceholder(node, ctx, '点阵无可渲染数据'); }
    var extent = chartExtent(series);
    var wrap = renderChartWrap(node);
    var svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
    series.forEach(function (s) {
      var n = s.values.length;
      s.values.forEach(function (v, i) {
        var x = n === 1 ? 50 : Math.round((i / (n - 1)) * 96) + 2;
        var y = Math.max(4, Math.min(96, Math.round(100 - ((v - extent.min) / (extent.max - extent.min)) * 92) - 4));
        svg.appendChild(svgEl('circle', { cx: x, cy: y, r: 2.8, fill: chartColor(s.tone), opacity: '0.9' }));
      });
    });
    wrap.appendChild(svg);
    return wrap;
  }
  // [结束] 函数 renderDotsChart

  // [开始] 函数 renderGanttChart（gantt：{start,end} 区间条，按时间轴归一化分行）
  function renderGanttChart(node, ctx) {
    var allRanges = [];
    var minStart = Infinity;
    var maxEnd = -Infinity;
    (Array.isArray(node.series) ? node.series : []).forEach(function (s) {
      if (!isPlainObject(s) || !Array.isArray(s.points)) { return; }
      s.points.forEach(function (p) {
        if (isPlainObject(p) && typeof p.start === 'number' && typeof p.end === 'number' && isFinite(p.start) && isFinite(p.end)) {
          allRanges.push({ start: p.start, end: p.end, tone: s.tone || '' });
          if (p.start < minStart) { minStart = p.start; }
          if (p.end > maxEnd) { maxEnd = p.end; }
        }
      });
    });
    if (!allRanges.length) { return renderChartPlaceholder(node, ctx, '甘特需要 {start,end} 数据点'); }
    var span = maxEnd - minStart;
    if (span <= 0) { span = 1; }
    var wrap = renderChartWrap(node);
    var svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
    var lane = Math.min(18, Math.floor(88 / allRanges.length));
    allRanges.forEach(function (range, i) {
      var y = 4 + i * (lane + 2);
      var x = Math.round(((range.start - minStart) / span) * 96);
      var w = Math.max(1.5, Math.round(((range.end - range.start) / span) * 96));
      svg.appendChild(svgEl('rect', { x: x, y: y, width: w, height: lane, fill: chartColor(range.tone), rx: 2, opacity: '0.95' }));
    });
    wrap.appendChild(svg);
    return wrap;
  }
  // [结束] 函数 renderGanttChart

  // [开始] 函数 renderDonutChart（donut：每系列总值 → 弧段环）
  function renderDonutChart(node, ctx) {
    var series = normalizeChartSeries(node, ctx);
    if (!series.length) { return renderChartPlaceholder(node, ctx, '环形无可渲染数据'); }
    var totals = series.map(function (s) { return s.values.reduce(function (a, b) { return a + Math.abs(b); }, 0); });
    var sum = totals.reduce(function (a, b) { return a + b; }, 0);
    if (sum <= 0) { return renderChartPlaceholder(node, ctx, '环形数值总和为 0'); }
    var wrap = renderChartWrap(node);
    var svg = svgEl('svg', { viewBox: '0 0 100 100' });
    var circumference = 2 * Math.PI * 15.9; // ≈100
    var offset = 0;
    totals.forEach(function (total, i) {
      if (total <= 0) { return; }
      var frac = total / sum;
      var dash = Math.max(1, frac * circumference - 1);
      svg.appendChild(svgEl('circle', {
        cx: 50, cy: 50, r: 15.9, fill: 'none', stroke: chartColor(series[i].tone), 'stroke-width': 9,
        'stroke-dasharray': dash + ' ' + (circumference - dash), 'stroke-dashoffset': -offset, opacity: '0.95'
      }));
      offset += frac * circumference;
    });
    wrap.appendChild(svg);
    return wrap;
  }
  // [结束] 函数 renderDonutChart

  // [开始] 函数 renderGaugeChart（gauge：单系列末值 → 半圆仪表 + 中心百分比）
  function renderGaugeChart(node, ctx) {
    var series = normalizeChartSeries(node, ctx);
    if (!series.length) { return renderChartPlaceholder(node, ctx, '仪表无可渲染数据'); }
    var s = series[0];
    var value = s.values[s.values.length - 1];
    var max = Math.max.apply(null, s.values);
    if (max <= 0) { max = 1; }
    var ratio = Math.max(0, Math.min(1, value / max));
    var wrap = renderChartWrap(node);
    var svg = svgEl('svg', { viewBox: '0 0 100 62' });
    var half = Math.PI * 30;
    svg.appendChild(svgEl('path', {
      d: 'M 20 55 A 30 30 0 0 1 80 55',
      fill: 'none', stroke: 'var(--cv-surface-3)', 'stroke-width': 9, 'stroke-linecap': 'round'
    }));
    svg.appendChild(svgEl('path', {
      d: 'M 20 55 A 30 30 0 0 1 80 55',
      fill: 'none', stroke: chartColor(s.tone), 'stroke-width': 9, 'stroke-linecap': 'round',
      'stroke-dasharray': Math.max(0.01, ratio * half) + ' ' + half
    }));
    svg.appendChild(svgEl('text', { x: 50, y: 46, 'text-anchor': 'middle', 'class': 'card-v2-chart-gauge-center', text: String(Math.round(ratio * 100)) + '%' }));
    wrap.appendChild(svg);
    return wrap;
  }
  // [结束] 函数 renderGaugeChart

  // [开始] 函数 renderCompositeBlock（渲染复合块）
  function renderCompositeBlock(node, ctx) {
    var type = node.type;
    var el = null;
    if (type === 'chart') {
      // K1 契约：全 kind 渲染；line/bar/donut/gauge/stacked/gantt/route/dots 用简单 SVG/CSS，实现不了走受控占位（不整卡拒绝）
      if (node.kind === 'sparkline') { return renderSparkline(node, ctx); }
      if (node.kind === 'line') { return renderLineChart(node, ctx, false); }
      if (node.kind === 'route') { return renderLineChart(node, ctx, true); }
      if (node.kind === 'bar') { return renderBarChart(node, ctx); }
      if (node.kind === 'stacked') { return renderStackedChart(node, ctx); }
      if (node.kind === 'dots') { return renderDotsChart(node, ctx); }
      if (node.kind === 'gantt') { return renderGanttChart(node, ctx); }
      if (node.kind === 'donut') { return renderDonutChart(node, ctx); }
      if (node.kind === 'gauge') { return renderGaugeChart(node, ctx); }
      return renderChartPlaceholder(node, ctx, '未知图表类型：' + node.kind);
    }
    if (type === 'statTile') {
      el = makeEl('div', 'card-v2-stat-tile');
      el.appendChild(makeEl('div', 'card-v2-stat-label', node.label || ''));
      el.appendChild(makeEl('div', 'card-v2-stat-value', node.value !== undefined ? String(node.value) : ''));
      if (node.delta !== undefined) { el.appendChild(makeEl('div', 'card-v2-stat-delta', String(node.delta))); }
      if (node.tone && ACCENTS.indexOf(node.tone) !== -1) { el.classList.add('card-v2-accent-' + node.tone); }
      if (node.miniBar !== undefined) {
        // K4 契约：miniBar 是 ≤100 的有限数值数组 → 竖向分段条组，max 归一化显示比例；
        // 0..1 标量为旧形状兼容（renderNode 直调路径），仍渲染为细进度条
        var mb = node.miniBar;
        if (Array.isArray(mb)) {
          if (mb.length > 100 || !mb.every(function (v) { return typeof v === 'number' && isFinite(v); })) {
            recordUnknown(ctx, 'miniBar 数组不合法，已忽略');
          } else {
            var mbMax = Math.max.apply(null, mb) || 0;
            var bars = makeEl('div', 'card-v2-mini-bars');
            bars.setAttribute('role', 'img');
            bars.setAttribute('aria-label', (node.label || '') + ' 迷你趋势');
            mb.forEach(function (v) {
              var seg = makeEl('div', 'card-v2-mini-seg');
              seg.style.height = mbMax > 0 ? Math.max(4, Math.round((v / mbMax) * 100)) + '%' : '0%';
              bars.appendChild(seg);
            });
            el.appendChild(bars);
          }
        } else if (inRange(mb, 0, 1)) {
          var miniTrack = makeEl('div', 'card-v2-mini-track');
          var miniFill = makeEl('div', 'card-v2-mini-fill');
          miniFill.style.width = Math.round(mb * 100) + '%';
          miniTrack.appendChild(miniFill);
          el.appendChild(miniTrack);
        } else {
          recordUnknown(ctx, 'miniBar 非法值，已忽略');
        }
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
      // K6 契约：state ∈ locked/active/done，渲染为中文状态文案
      el = makeEl('div', 'card-v2-stage-badge');
      el.appendChild(makeEl('span', 'card-v2-badge', node.number !== undefined ? String(node.number) : ''));
      el.appendChild(makeEl('span', '', node.label || ''));
      var stageStateLabel = { locked: '未解锁', active: '进行中', done: '已完成' }[node.state] || node.state;
      if (node.state) { el.appendChild(makeEl('span', 'card-v2-badge', stageStateLabel)); }
      return el;
    }
    if (type === 'dotStreak') {
      // K6 契约：state ∈ done/pending/unknown；pending/unknown 渲染为默认灰点
      el = makeEl('div', 'card-v2-dot-streak');
      var days = Array.isArray(node.days) ? node.days : [];
      days.forEach(function (day) {
        var dot = makeEl('span', 'card-v2-dot');
        dot.title = day.date || '';
        if (day.state === 'done') { dot.classList.add('is-done'); }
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
      // 视觉打磨：每行「标签 + 值（右对齐）」+ 比例进度条，不再把字符串 value 当 current 算成 0/100
      el = makeEl('div', 'card-v2-progress-group');
      var items = Array.isArray(node.items) ? node.items : [];
      items.forEach(function (item) {
        var ratio = inRange(item.ratio, 0, 1) ? item.ratio : 0;
        var row = makeEl('div', 'card-v2-progress');
        var head = makeEl('div', 'card-v2-progress-head');
        head.appendChild(makeEl('span', 'card-v2-progress-label', item.label || ''));
        head.appendChild(makeEl('span', 'card-v2-progress-value', item.value !== undefined ? String(item.value) : Math.round(ratio * 100) + '%'));
        row.appendChild(head);
        var track = makeEl('div', 'card-v2-progress-track');
        var fill = makeEl('div', 'card-v2-progress-fill');
        fill.style.width = Math.round(ratio * 100) + '%';
        track.appendChild(fill);
        row.appendChild(track);
        el.appendChild(row);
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

  // [开始] 函数 renderBlock（渲染块，叶子与复合分发；样式层 fail-soft 不再丢块）
  function renderBlock(node, ctx) {
    if (!isPlainObject(node) || typeof node.type !== 'string') {
      recordUnknown(ctx, '块缺少类型');
      return null;
    }
    var el = null;
    if (LEAF_TYPES.indexOf(node.type) !== -1) { el = renderLeafBlock(node, ctx); }
    else if (COMPOSITE_TYPES.indexOf(node.type) !== -1) { el = renderCompositeBlock(node, ctx); }
    else {
      if (ctx.unknownBlocks.indexOf(node.type) === -1) { ctx.unknownBlocks.push(node.type); }
      recordUnknown(ctx, '未知块类型：' + node.type);
      el = makeEl('div', 'card-v2-unknown', '未知块：' + node.type);
      return el;
    }
    if (el === null) { return null; }
    applyStyle(node, el, ctx);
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
        // K7：fr 轨道映射为 minmax(0, Xfr)，允许收缩，避免窄容器下轨道 min-content 横向溢出
        else if (track.unit === 'fr' && inRange(track.value, 1, 12)) { parts.push('minmax(0,' + track.value + 'fr)'); }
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
    applyStyle(node, el, ctx);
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

  // [开始] 函数 surfaceColor（K3 契约：from/to 允许 11 色板名或严格十六进制 → CSS 颜色值）
  function surfaceColor(value) {
    if (typeof value !== 'string') { return null; }
    if (isValidHexColor(value)) { return value; }
    if (ACCENTS.indexOf(value) !== -1) { return 'var(--cv-accent-' + value + ')'; }
    return null;
  }
  // [结束] 函数 surfaceColor

  // [开始] 函数 applySurface（K3 契约：variant gradient 消费 from/to/angle/padding（CSS linear-gradient））
  function applySurface(card, el, ctx) {
    var surface = isPlainObject(card.surface) ? card.surface : {};
    if (surface.variant === 'gradient') {
      var from = surfaceColor(surface.from);
      var to = surfaceColor(surface.to);
      if (!from || !to) {
        recordUnknown(ctx, '渐变 from/to 必须是受控色板名或十六进制颜色');
        return;
      }
      var angle = surface.angle !== undefined ? surface.angle : 135;
      if (!inRange(angle, 0, 360)) { recordUnknown(ctx, '渐变角度超限'); return; }
      el.classList.add('card-v2-surface-gradient');
      el.style.setProperty('--card-v2-gradient-from', from);
      el.style.setProperty('--card-v2-gradient-to', to);
      el.style.setProperty('--card-v2-gradient-angle', angle + 'deg');
    }
    if (surface.variant === 'bleed') { el.style.borderRadius = '0px'; }
    if (surface.padding !== undefined) {
      // K3 契约：padding ∈ none/sm/md/lg（fail-soft：非法值只丢该属性）
      var pad = null;
      if (surface.padding === 'none') { pad = '0px'; }
      else if (surface.padding === 'sm') { pad = 'var(--cv-space-3)'; }
      else if (surface.padding === 'md') { pad = 'var(--cv-space-4)'; }
      else if (surface.padding === 'lg') { pad = 'var(--cv-space-5)'; }
      if (pad === null) { recordUnknown(ctx, 'surface.padding 只接受 none/sm/md/lg'); }
      else { el.style.padding = pad; }
    }
  }
  // [结束] 函数 applySurface

  // [开始] 函数 evidenceText（依据/来源/不确定性条目的防御式文本提取）
  function evidenceText(item) {
    if (typeof item === 'string') { return item; }
    if (typeof item === 'number' || typeof item === 'boolean') { return String(item); }
    if (!isPlainObject(item)) { return ''; }
    var keys = ['text', 'label', 'title', 'quote', 'sourceText', 'summary', 'name', 'value', 'description'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof item[keys[i]] === 'string' && item[keys[i]]) { return item[keys[i]]; }
    }
    if (typeof item.url === 'string' && item.url) { return item.url; }
    if (typeof item.factId === 'string' && item.factId) { return item.factId; }
    if (typeof item.conversationId === 'string' && item.conversationId) { return item.conversationId; }
    if (typeof item.taskId === 'string' && item.taskId) { return item.taskId; }
    return '';
  }
  // [结束] 函数 evidenceText

  // [开始] 函数 sourceTypeLabel（来源类型 → 用户可读标签）
  function sourceTypeLabel(item) {
    var type = isPlainObject(item) ? (item.type || item.kind || item.sourceType || '') : '';
    var map = { task: '任务', user_input: '用户输入', userInput: '用户输入', memory: '记忆', brief: '简报', web: '网页', web_fetch: '网页', text: '文字摘要', summary: '文字摘要', model: '模型', feed: '信息流' };
    return map[type] || (typeof type === 'string' && type ? type : '来源');
  }
  // [结束] 函数 sourceTypeLabel

  // [开始] 函数 isSafePermalink（A2 来源锚跳转白名单：同页锚点/站内相对路径/绝对 http(s)；javascript:/data: 一律拒绝）
  function safePermalink(value) {
    if (typeof value !== 'string' || !value || /[\u0000-\u0020\\]/.test(value)) { return ''; }
    if (value.charAt(0) === '#') { return value; }
    if (value.charAt(0) === '/') {
      if (value.charAt(1) === '/' || value.charAt(1) === '\\') { return ''; }
      try {
        var localUrl = new URL(value, window.location.href);
        if (window.location.origin && window.location.origin !== 'null' && localUrl.origin !== window.location.origin) { return ''; }
        /* 规范化后再验一次：/a/..//example.org 的 pathname 会变成 //example.org */
        if (localUrl.pathname.charAt(1) === '/' || localUrl.pathname.charAt(1) === '\\') { return ''; }
        return localUrl.pathname + localUrl.search + localUrl.hash;
      } catch (e) { return ''; }
    }
    return isValidHttpUrl(value) ? value : '';
  }
  function isSafePermalink(value) { return !!safePermalink(value); }
  // [结束] 函数 isSafePermalink

  // [开始] 函数 sourceUnavailableText（A2：跨账号/已删除/不可访问 → 统一「来源不可用」提示，不裸报错）
  function sourceUnavailableText(status) {
    var map = {
      stale: '来源不可用（已更正）',
      missing: '来源不可用（已删除）',
      foreign: '来源不可用（跨账号）',
      unknown: '来源不可用（不可访问）',
      unavailable: '来源不可用（无有效来源引用）'
    };
    return map[status] || '来源不可用';
  }
  // [结束] 函数 sourceUnavailableText

  // [开始] 函数 renderEvidenceSource（A2 来源锚消费：valid → <a> 点击链跳原始对话/记忆；其余 → 来源不可用）
  function renderEvidenceSource(item, ctx) {
    var label = sourceTypeLabel(item);
    var text = evidenceText(item);
    var anchor = isPlainObject(item) ? item.anchor : null;
    var ref = isPlainObject(anchor) && typeof anchor.ref === 'string' ? anchor.ref : '';
    var target = isPlainObject(anchor) ? (typeof anchor.factId === 'string' ? anchor.factId : (typeof anchor.conversationId === 'string' ? anchor.conversationId : '')) : '';
    var title = text ? label + '：' + text : (target ? label + '：' + target : label);
    if (ref !== 'fact' && ref !== 'conversation') {
      // 无来源锚或 ref:'none'（task/web 等，跳转走既有动作）→ 遗留纯标签渲染
      return makeEl('span', 'card-v2-evidence-source', title);
    }
    var status = isPlainObject(anchor) && typeof anchor.status === 'string' ? anchor.status : '';
    var permalink = isPlainObject(anchor) && typeof anchor.permalink === 'string' ? anchor.permalink : '';
    var safeLink = status === 'valid' ? safePermalink(permalink) : '';
    if (safeLink) {
      var link = makeEl('a', 'card-v2-evidence-source is-link', title);
      link.setAttribute('href', safeLink); // 点击链：来源 → 原始对话/记忆锚点
      link.setAttribute('data-source-status', status);
      if (target) { link.setAttribute('data-source-target', target); }
      if (isValidHttpUrl(safeLink)) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
      return link;
    }
    var unavailable = makeEl('span', 'card-v2-evidence-source is-unavailable', label + '：来源不可用');
    unavailable.setAttribute('data-source-status', status || 'unknown');
    if (target) { unavailable.setAttribute('data-source-target', target); }
    unavailable.setAttribute('title', sourceUnavailableText(status));
    return unavailable;
  }
  // [结束] 函数 renderEvidenceSource

  // [开始] 函数 renderEvidence（P1-6：依据折叠 / 来源标签 / 不确定性提示；灰字小号，视觉层级低于正文）
  function renderEvidence(card, ctx) {
    var evidence = isPlainObject(card.evidence) ? card.evidence : null;
    if (!evidence) { return null; }
    var basis = Array.isArray(evidence.basis) ? evidence.basis : [];
    var sources = evidence.sources;
    if (isPlainObject(sources) || typeof sources === 'string') { sources = [sources]; } // 兼容单对象/字符串来源
    if (!Array.isArray(sources)) { sources = []; }
    var uncertainty = isPlainObject(evidence.uncertainty) ? evidence.uncertainty : null;
    var items = uncertainty && Array.isArray(uncertainty.items) ? uncertainty.items : [];
    if (basis.length === 0 && sources.length === 0 && items.length === 0 && !(uncertainty && uncertainty.recorded === true)) { return null; }
    var section = makeEl('section', 'card-v2-evidence');
    section.setAttribute('aria-label', '依据与来源');
    if (basis.length) {
      var details = document.createElement('details');
      details.className = 'card-v2-evidence-details';
      details.appendChild(makeEl('summary', '', '依据（' + basis.length + '）'));
      var list = makeEl('ul', 'card-v2-evidence-basis');
      basis.forEach(function (item) {
        var text = evidenceText(item);
        if (text) { list.appendChild(makeEl('li', '', text)); }
      });
      if (list.children.length) { details.appendChild(list); }
      section.appendChild(details);
    }
    if (sources.length) {
      var row = makeEl('div', 'card-v2-evidence-sources');
      row.appendChild(makeEl('span', 'card-v2-evidence-title', '来源'));
      sources.forEach(function (item) {
        row.appendChild(renderEvidenceSource(item, ctx));
      });
      section.appendChild(row);
    }
    if (items.length) { /* v4：没有明细的「已记录不确定性」对用户是空话，不渲染 */
      var warning = makeEl('div', 'card-v2-evidence-warning');
      warning.appendChild(makeEl('span', 'card-v2-evidence-title', '不确定性'));
      if (items.length) {
        var uncertaintyList = makeEl('ul', 'card-v2-evidence-basis');
        items.forEach(function (item) {
          var text = evidenceText(item);
          if (text) { uncertaintyList.appendChild(makeEl('li', '', text)); }
        });
        warning.appendChild(uncertaintyList);
      } else {
        warning.appendChild(makeEl('span', '', '已记录不确定性（未列明细）'));
      }
      section.appendChild(warning);
    }
    return section.children.length ? section : null;
  }
  // [结束] 函数 renderEvidence

  // [开始] 函数 renderCard（渲染整卡，输入 JSON 输出 DOM）
  function renderCard(card, hostSlotsOrOptions, maybeHostContext) {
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
    // 宿主入参兼容两种写法：
    //   renderCard(card, hostSlots, hostContext)   ——旧 hostSlots 直传 + 追加第三参
    //   renderCard(card, { hostSlots, hostContext }) ——P1-5 新签名
    // hostContext = { taskId, taskVersion, onFeedback, manageSnapshot? }；taskVersion 缺失 → 反馈按钮灰掉
    var hostSlots = hostSlotsOrOptions;
    var hostContext = maybeHostContext;
    if (isPlainObject(hostSlotsOrOptions)) {
      var optionKeys = Object.keys(hostSlotsOrOptions);
      var wrappedOptions = optionKeys.indexOf('hostContext') !== -1 || optionKeys.indexOf('hostSlots') !== -1;
      var contextKeys = ['taskVersion', 'taskId', 'targetId', 'onFeedback', 'manageSnapshot'];
      var looksLikeHostContext = !wrappedOptions && optionKeys.some(function (key) { return contextKeys.indexOf(key) !== -1; });
      if (wrappedOptions) {
        hostSlots = Object.prototype.hasOwnProperty.call(hostSlotsOrOptions, 'hostSlots') ? hostSlotsOrOptions.hostSlots : undefined;
        hostContext = Object.prototype.hasOwnProperty.call(hostSlotsOrOptions, 'hostContext') ? hostSlotsOrOptions.hostContext : maybeHostContext;
      } else if (looksLikeHostContext) {
        // 兼容宿主误把 hostContext 当第二参：按 hostContext 处理，避免被当 hostSlots 整卡拒绝
        hostSlots = undefined;
        hostContext = hostSlotsOrOptions;
        if (!hostContextWarned && typeof console !== 'undefined' && console.warn) {
          hostContextWarned = true;
          console.warn('[card-v2] renderCard 第二参疑似 hostContext（未用 {hostContext:...} 包装），已按 hostContext 处理；推荐 renderCard(card, {hostSlots, hostContext})');
        }
      }
    }
    var ctx = createContext(card);
    ctx.hostContext = isPlainObject(hostContext) ? hostContext : null;
    if (ctx.hostContext && isPlainObject(ctx.hostContext.manageSnapshot) && Number.isSafeInteger(ctx.hostContext.manageSnapshot.version) && typeof ctx.hostContext.manageSnapshot.contentHash === 'string') {
      ctx.manageSnapshot = ctx.hostContext.manageSnapshot;
    }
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
    // 结构 fail-closed 兜底：整卡拒绝时返回受控失败卡（绝不返回 0 字符空壳）
    function rejectCard(reason) {
      if (reason) { recordUnknown(ctx, reason); }
      fallback.appendChild(makeEl('div', 'card-v2-unknown', '卡片结构不合法'));
      fallback.unknown = ctx.unknown;
      fallback.unknownBlocks = ctx.unknownBlocks;
      return fallback;
    }
    // CARD-SCHEMA rev3 §十一.3：先结构/块/动作/槽位（fail-closed 整卡拒绝）→ 后样式（fail-soft 只丢属性）
    var sections;
    if (card.sections !== undefined) {
      if (!Array.isArray(card.sections)) { return rejectCard('章节结构不合法：sections 不是数组'); }
      sections = card.sections;
    } else if (card.blocks !== undefined) {
      if (!Array.isArray(card.blocks)) { return rejectCard('结构不合法：blocks 不是数组'); }
      sections = [{ role: 'body', children: card.blocks }];
    } else {
      sections = [];
    }
    if (!buildActionMap(card.actions, ctx)) { return rejectCard(); }
    var counter = { count: 0, ids: new Set() };
    for (var sIdx = 0; sIdx < sections.length; sIdx++) {
      var section = sections[sIdx];
      if (!isPlainObject(section)) { return rejectCard('章节结构不合法'); }
      var sectionRole = section.role === undefined ? 'body' : section.role;
      if (SECTION_ROLES.indexOf(sectionRole) === -1) { return rejectCard('未知章节角色：' + sectionRole); }
      if (!validateNodeTree(section.children, ctx, 0, counter, ctx.actionIds)) { return rejectCard(); }
    }
    if (!validateDeclaredSlots(card.slots, ctx)) { return rejectCard(); }
    if (!validateHostSlots(hostSlots, ctx)) { return rejectCard(); }
    var slots = resolveSlots(card, hostSlots);
    var slotActionObjs = collectSlotActions(slots.actions, ctx);
    if (slotActionObjs === null) { return rejectCard(); }
    // P1-5：报告类反馈只认 hostContext.taskVersion（card.version 是迁移版本，不能当任务版本）
    ctx.reportTargetState = feedbackTargetState(card, ctx.hostContext);
    ctx.reportTarget = ctx.reportTargetState.target;
    // 结构/块/动作/槽位全部通过后，才进入样式层（样式未知 fail-soft，只丢属性并继续渲染）
    var theme = 'light';
    if (card.theme !== undefined) {
      if (card.theme === 'dark' || card.theme === 'light' || card.theme === 'auto') { theme = card.theme === 'dark' ? 'dark' : 'light'; }
      else { recordUnknown(ctx, '未知 card.theme，已回落 light：' + card.theme); }
    }
    var root = makeEl('article', 'card-v2');
    root.setAttribute('data-theme', theme);
    var density = card.density === 'coarse' ? 'coarse' : (card.style && card.style.density === 'coarse' ? 'coarse' : 'fine');
    root.classList.add('card-v2-density-' + density);
    if (card.id) { root.setAttribute('data-card-id', String(card.id)); }
    if (card.kind) { root.setAttribute('data-kind', String(card.kind)); }
    applySurface(card, root, ctx);
    applyStyle(card, root, ctx);
    var footerEl = null;
    sections.forEach(function (sec) {
      var role = sec.role === undefined ? 'body' : sec.role;
      var secEl = makeEl('section', 'card-v2-' + role);
      if (role === 'footer') { footerEl = secEl; }
      sec.children.forEach(function (child) {
        var childEl = renderNode(child, ctx, 0);
        if (childEl) { secEl.appendChild(childEl); }
      });
      root.appendChild(secEl);
    });
    // P1-6：evidence 展示在正文之后、footer 之前，灰字小号不抢主内容
    var evidenceEl = renderEvidence(card, ctx);
    if (evidenceEl) {
      if (footerEl) { root.insertBefore(evidenceEl, footerEl); } else { root.appendChild(evidenceEl); }
    }
    var slotList = Array.isArray(slotActionObjs) ? slotActionObjs : [];
    var mountTarget = footerEl || root;
    if (slotList.length > 0) {
      mountTarget.appendChild(renderActions(slotList, 'footer', ctx));
    }
    // K2：footer 挂载的 actionRefs 渲染到卡 footer（排除已被槽位动作渲染的 id，避免同一按钮出现两次）
    var footerRefActions = Array.isArray(ctx.footerActionRefs) ? ctx.footerActionRefs : [];
    if (footerRefActions.length > 0) {
      var slotIds = {};
      slotList.forEach(function (action) { slotIds[action.id] = true; });
      var uniqFooter = [];
      footerRefActions.forEach(function (action) {
        if (!slotIds[action.id] && uniqFooter.indexOf(action) === -1) { uniqFooter.push(action); }
      });
      if (uniqFooter.length > 0) { mountTarget.appendChild(renderActions(uniqFooter, 'footer', ctx)); }
    }
    var updatedEl = renderUpdatedAt(slots.updatedAt, ctx);
    if (updatedEl) { mountTarget.appendChild(updatedEl); }
    mountTarget.appendChild(renderFeedback(card, ctx));
    root.unknown = ctx.unknown;
    root.unknownBlocks = ctx.unknownBlocks;
    return root;
  }
  // [结束] 函数 renderCard

  // [开始] 函数 renderEnvelope（卡片 API 新信封 {card, taskVersion} → DOM；taskVersion 自动进 hostContext）
  // 宿主取 GET/POST /api/generate/v1/card 的响应直接传入；taskVersion 是任务权威版本，不是 card.version。
  // 409 语义：card_v2.task_version_unavailable / task_version_conflict 由宿主 fetch 层处理（未拿到信封时不要渲染半张卡）。
  function renderEnvelope(envelope, options) {
    ensureStyle();
    var opts = isPlainObject(options) ? options : {};
    if (!isPlainObject(envelope) || !isPlainObject(envelope.card)) {
      var failed = makeEl('article', 'card-v2');
      failed.setAttribute('data-theme', 'light');
      failed.appendChild(makeEl('div', 'card-v2-unknown', '卡片信封不合法：缺少 card'));
      failed.unknown = ['卡片信封不合法：缺少 card'];
      failed.unknownBlocks = [];
      return failed;
    }
    var hostContext = isPlainObject(opts.hostContext) ? Object.assign({}, opts.hostContext) : {};
    if (envelope.taskVersion !== undefined && envelope.taskVersion !== null && !Object.prototype.hasOwnProperty.call(hostContext, 'taskVersion')) {
      hostContext.taskVersion = envelope.taskVersion;
    }
    return renderCard(envelope.card, { hostSlots: opts.hostSlots, hostContext: hostContext });
  }
  // [结束] 函数 renderEnvelope

  var CardV2Renderer = {
    renderCard: renderCard,
    renderEnvelope: renderEnvelope,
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
    renderActionConfirmation: renderActionConfirmation,
    renderFeedback: renderFeedback,
    resolveSlots: resolveSlots,
    resolveFeedbackTarget: feedbackTarget,
    resolveFeedbackTargetState: feedbackTargetState,
    resolveTaskId: resolveTaskId,
    ACCENTS: ACCENTS,
    ADJUST_MAX_LENGTH: ADJUST_MAX_LENGTH,
    VERSION: VERSION
  };

  // [开始] 函数 expose（挂载全局与模块导出）
  if (typeof global !== 'undefined') { global.CardV2Renderer = CardV2Renderer; }
  if (typeof module !== 'undefined' && module.exports) { module.exports = CardV2Renderer; }
  if (typeof exports !== 'undefined') { exports.CardV2Renderer = CardV2Renderer; }
  // [结束] 函数 expose

})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
