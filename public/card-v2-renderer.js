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
  // 反馈唯一入口（docs/api/report-entry.md）：旧 /api/tomorrow/manage/feedback 路由不存在，禁止再调。
  var MANAGE_URL = '/api/tomorrow/manage';
  var ADJUST_MAX_LENGTH = 2000; // CARD-SCHEMA feedback.adjustMaxLength（契约上限；服务端写口另有更严实现，失败时如实展示）
  var hostContextWarned = false; // 第二参误传 hostContext 时只 warn 一次
  // [结束] 常量 VERSION

  // [开始] 常量 ACCENTS（11 个色板）
  var ACCENTS = ['sky', 'teal', 'cyan', 'amber', 'rose', 'emerald', 'indigo', 'red', 'green', 'slate', 'orange'];
  var ACTION_COLORS = ['sky', 'red'];
  var ACTION_NAMES = ['chat.composer.fill', 'web.open', 'connector.navigate'];
  var FEEDBACK_KINDS = ['useful', 'not_interested', 'adjust', 'report'];
  var MOUNTS = ['footer', 'inline', 'icon'];
  // [结束] 常量 ACCENTS

  // [开始] 常量 结构白名单（CARD-SCHEMA §三/§四/§十一：结构/块/动作/槽位 fail-closed 共用）
  var LEAF_TYPES = ['checklist', 'callout', 'text', 'list', 'kv', 'quote', 'timeline', 'table', 'progress', 'image', 'link', 'divider', 'spacer', 'badge', 'chip', 'icon'];
  var COMPOSITE_TYPES = ['statTile', 'newsRow', 'stageBadge', 'dotStreak', 'eventRow', 'progressGroup', 'expandable', 'chart'];
  var SECTION_ROLES = ['header', 'title', 'subtitle', 'body', 'footer'];
  var SLOT_KEYS = ['actions', 'updatedAt'];
  // [结束] 常量 结构白名单

  // [开始] 函数 apiGet（v3 纪律，原样保留）
  async function apiGet(path) { try { const r = await fetch(path, { credentials: 'include', headers: { 'X-Requested-With': 'fetch'}}); if (!r.ok) throw new Error('http ' + r.status); return await r.json();} catch (e) { return null;}}
  // [结束] 函数 apiGet

  // [开始] 函数 apiPost（反馈专用，同风格 POST JSON）
  async function apiPost(path, body) { try { const r = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error('http ' + r.status); return await r.json(); } catch (e) { return null; } }
  // [结束] 函数 apiPost

  // [开始] 函数 apiManage（manage API 请求：保留 HTTP status 与 JSON，用于区分 202/200/409）
  async function apiManage(method, body) {
    try {
      var init = { method: method, credentials: 'include', headers: { 'X-Requested-With': 'fetch' } };
      if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
      var response = await fetch(MANAGE_URL, init);
      var data = null;
      try { data = await response.json(); } catch (e) { data = null; }
      return { status: response.status, ok: response.ok, data: data };
    } catch (error) {
      return { status: 0, ok: false, data: null, error: error && error.message ? error.message : 'network_error' };
    }
  }
  // [结束] 函数 apiManage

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
      ":root{",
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
      "--cv-progress-height:8px;--cv-dot-size:10px;--cv-sparkline-height:48px;--cv-spark-gap:2px;",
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
      ".card-v2-container-grid{display:grid;gap:var(--cv-space-3);}",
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
      ".card-v2-table{width:100%;overflow:hidden;border:var(--cv-hairline) solid var(--cv-line-soft);border-radius:var(--cv-radius-tile);border-collapse:separate;border-spacing:0;color:var(--cv-ink);font-size:var(--cv-font-aux);line-height:var(--cv-lh-aux);}",
      ".card-v2-table th,.card-v2-table td{padding:var(--cv-space-2) var(--cv-space-3);text-align:left;border-bottom:var(--cv-hairline) solid var(--cv-line-soft);}",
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
          if (!Array.isArray(node.tracks) || node.tracks.length > 8) { return failStructure(ctx, '轨道结构不合法'); }
          for (var t = 0; t < node.tracks.length; t++) {
            var track = node.tracks[t];
            var trackOk = isPlainObject(track) && (track.unit === 'auto' || (track.unit === 'fr' && inRange(track.value, 1, 12)));
            if (!trackOk) { return failStructure(ctx, '轨道结构不合法'); }
          }
        }
        if (node.gap !== undefined && !(typeof node.gap === 'number' && inRange(node.gap, 0, 48))) { return failStructure(ctx, '容器 gap 只接受字段化数值'); }
        if (!validateNodeTree(node.children, ctx, depth + 1, counter, actionIds)) { return false; }
      } else if (LEAF_TYPES.indexOf(type) !== -1 || COMPOSITE_TYPES.indexOf(type) !== -1) {
        if (type === 'list' || type === 'checklist' || type === 'kv' || type === 'timeline') {
          if (!Array.isArray(node.items)) { return failStructure(ctx, '块结构不合法：' + type + '.items'); }
        }
        if (type === 'table') {
          if (!Array.isArray(node.columns) || !Array.isArray(node.rows)) { return failStructure(ctx, '块结构不合法：table'); }
          for (var r = 0; r < node.rows.length; r++) {
            if (Array.isArray(node.rows[r]) && node.rows[r].length !== node.columns.length) { return failStructure(ctx, '表格行宽不一致'); }
          }
        }
        if (type === 'timeline' && node.at !== undefined && node.time !== undefined) { return failStructure(ctx, '时间线冲突字段 at/time'); }
        if (type === 'expandable') {
          if (!Array.isArray(node.children)) { return failStructure(ctx, '块结构不合法：expandable.children'); }
          if (!validateNodeTree(node.children, ctx, depth + 1, counter, actionIds)) { return false; }
        }
        if (type === 'chart' && node.kind !== 'sparkline') { return failStructure(ctx, '未知图表类型：' + node.kind); }
        if (node.actionRefs !== undefined) {
          if (!Array.isArray(node.actionRefs)) { return failStructure(ctx, 'actionRefs 不是数组'); }
          for (var a = 0; a < node.actionRefs.length; a++) {
            if (typeof node.actionRefs[a] !== 'string' || !actionIds.has(node.actionRefs[a])) { return failStructure(ctx, '孤立 actionRef：' + node.actionRefs[a]); }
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
    if (result && result.status === 404) { return '管理接口未启用（需 MANAGE_BYPASS=1），反馈未提交'; }
    if (result && result.status === 401) { return '未登录或会话失效，反馈未提交'; }
    var code = result && result.data && result.data.code ? result.data.code : '';
    if (code === 'version_conflict') { return '目标版本已变化，请刷新后重试（本次未生效）'; }
    if (code === 'capability_denied') { return '缺少 preferences.edit 授权，调整未生效'; }
    if (code === 'unsupported_target' || code === 'target_not_found') { return '目标任务不可用，反馈未提交'; }
    if (code === 'invalid_content') { return '调整文本不合法（服务端拒绝），反馈未提交'; }
    if (code === 'operation_conflict') { return '同一 operationId 载荷冲突，反馈未提交'; }
    if (code) { return '反馈失败：' + code + '（未生效）'; }
    return '反馈失败：HTTP ' + (result ? result.status : 'unknown') + '（未生效）';
  }
  // [结束] 函数 feedbackFailureText

  // [开始] 函数 readOperationStatus（GET manage 按 operationId 查真实状态；未知返回 operation:null）
  async function readOperationStatus(operationId) {
    var res = await apiManage('GET');
    if (!res.ok || !res.data || !Array.isArray(res.data.operations)) { return { ok: false, operation: null, result: res }; }
    for (var i = 0; i < res.data.operations.length; i++) {
      if (res.data.operations[i] && res.data.operations[i].operationId === operationId) { return { ok: true, operation: res.data.operations[i], result: res }; }
    }
    return { ok: true, operation: null, result: res };
  }
  // [结束] 函数 readOperationStatus

  // [开始] 函数 finishFeedback（202 已受理 ≠ 实际完成：查状态 + 一次 process 重试，明确区分）
  async function finishFeedback(operationId) {
    var poll = await readOperationStatus(operationId);
    var op = poll.operation;
    if (op && op.status === 'applied') { return { accepted: true, done: true, status: 'applied' }; }
    if (op && op.status && op.status !== 'queued') { return { accepted: true, done: false, status: op.status }; }
    var retry = await apiManage('POST', { type: 'process', operationId: operationId });
    if (retry.ok) {
      var again = await readOperationStatus(operationId);
      var op2 = again.operation;
      if (op2 && op2.status === 'applied') { return { accepted: true, done: true, status: 'applied' }; }
      if (op2 && op2.status && op2.status !== 'queued') { return { accepted: true, done: false, status: op2.status }; }
    }
    return { accepted: true, done: false, status: 'queued' };
  }
  // [结束] 函数 finishFeedback

  // [开始] 函数 postFeedback（P1-4：report/useful/not_interested/adjust 统一走 POST /api/tomorrow/manage）
  async function postFeedback(action, extra, ctx, button) {
    var target = ctx.reportTarget;
    if (!target) {
      var reason = (ctx.reportTargetState && ctx.reportTargetState.reason) || 'host_context_missing';
      markFeedback(ctx, feedbackDisabledText(reason) + '，未提交', true);
      notifyHost(ctx, { action: action, accepted: false, done: false, reason: reason });
      return false;
    }
    var body = {
      action: action,
      operationId: newOperationId(),
      targetType: 'task',
      targetId: target.taskId,
      targetVersion: target.taskVersion
    };
    var baseLabel = button ? (button.getAttribute('data-label') || button.textContent) : '';
    if (button) { button.disabled = true; button.textContent = '提交中…'; }
    markFeedback(ctx, '', false);
    if (action === 'adjust') {
      var rawText = extra && extra.text !== undefined ? String(extra.text) : '';
      var text = rawText.trim();
      var chars = Array.from(text).length;
      if (!chars || chars > ADJUST_MAX_LENGTH) {
        markFeedback(ctx, '调整文本需 1–' + ADJUST_MAX_LENGTH + ' 字，未提交', true);
        if (button) { button.disabled = false; button.textContent = baseLabel; }
        return false;
      }
      var snapshot = ctx.manageSnapshot;
      if (!snapshot) {
        var state = await apiManage('GET');
        if (!state.ok || !state.data || !state.data.snapshot) {
          markFeedback(ctx, feedbackFailureText(state), true);
          if (button) { button.disabled = false; button.textContent = baseLabel; }
          return false;
        }
        var capabilities = Array.isArray(state.data.capabilities) ? state.data.capabilities : [];
        var editCap = capabilities.filter(function (capability) { return capability && capability.capabilityId === 'preferences.edit'; })[0];
        if (!editCap || editCap.state !== 'granted') {
          markFeedback(ctx, '缺少 preferences.edit 授权，调整未生效（未提交）', true);
          if (button) { button.disabled = false; button.textContent = baseLabel; }
          return false;
        }
        ctx.manageSnapshot = state.data.snapshot;
        snapshot = ctx.manageSnapshot;
      }
      body.content = { text: text };
      body.expectedVersion = snapshot.version;
      body.expectedHash = snapshot.contentHash;
    }
    var result = await apiManage('POST', body);
    notifyHost(ctx, { action: action, operationId: body.operationId, accepted: result.ok, done: false, status: result.status, code: result.data && result.data.code ? result.data.code : null });
    if (!result.ok) {
      markFeedback(ctx, feedbackFailureText(result), true);
      if (button) { button.disabled = false; button.textContent = baseLabel; }
      return false;
    }
    if (result.status === 202) { markFeedback(ctx, '已受理（queued），正在确认是否生效…', false); }
    else { markFeedback(ctx, '接口已响应，正在确认操作状态…', false); }
    var finish = await finishFeedback(body.operationId);
    var statusText;
    if (finish.done) { statusText = '已生效（applied）'; }
    else if (finish.status === 'queued') { statusText = '已受理（queued），尚未完成——202 不等于已生效，可稍后重试'; }
    else { statusText = '处理失败：' + finish.status + '（未生效）'; }
    markFeedback(ctx, statusText, !finish.done);
    if (button) { button.textContent = finish.done ? '已生效' : '已受理'; }
    notifyHost(ctx, { action: action, operationId: body.operationId, accepted: true, done: finish.done, status: finish.status });
    return finish.done;
  }
  // [结束] 函数 postFeedback

  // [开始] 函数 renderFeedback（四类反馈按钮；report 入口为 manage API，版本未知时全部灰掉并提示）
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
          [['继续跟进', '保持当前方向继续跟进'], ['优先展示', '这类内容优先展示']].forEach(function (pair) {
            var opt = makeEl('button', 'card-v2-feedback-btn', pair[0]);
            opt.type = 'button';
            opt.addEventListener('click', function () { input.value = pair[1]; input.focus(); });
            quick.appendChild(opt);
          });
          var submit = makeEl('button', 'card-v2-feedback-btn', '提交调整');
          submit.type = 'button';
          submit.addEventListener('click', function () {
            var text = input.value.trim();
            if (!text) { markFeedback(ctx, '调整文本不能为空，未提交', true); input.focus(); return; }
            if (Array.from(text).length > ADJUST_MAX_LENGTH) { markFeedback(ctx, '调整文本超过 ' + ADJUST_MAX_LENGTH + ' 字，未提交', true); return; }
            postFeedback('adjust', { text: text }, ctx, submit);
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
      if (node.miniBar !== undefined) {
        // 视觉打磨：miniBar 是 0..1 的比例 → 细进度条（旧实现按垂直 bar 高度画，数字/数组会退化成一条线）
        var ratio = inRange(node.miniBar, 0, 1) ? node.miniBar : 0;
        var miniTrack = makeEl('div', 'card-v2-mini-track');
        var miniFill = makeEl('div', 'card-v2-mini-fill');
        miniFill.style.width = Math.round(ratio * 100) + '%';
        miniTrack.appendChild(miniFill);
        el.appendChild(miniTrack);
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
        if (day.state === 'today') { dot.classList.add('is-today'); }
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
        var label = sourceTypeLabel(item);
        var text = evidenceText(item);
        row.appendChild(makeEl('span', 'card-v2-evidence-source', text ? label + '：' + text : label));
      });
      section.appendChild(row);
    }
    if (items.length || (uncertainty && uncertainty.recorded === true)) {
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
