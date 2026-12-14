// public/tck/today-tck.js —— 今天页 TCK 区（任务卡⑪ 页面接入 + ⑫ 反馈回路 + 十三节对照 Today 补齐）。
// 二·补规则：全部逻辑放 public/tck/；tomorrow.html 只保留钩子（import map / #tckToday 容器 / 本模块脚本
// + web.open 的 A3 动作桥一行）。本文件不调用页面内部函数、绝不直接开窗（fail-closed）。
// 十三节（cc 后端已上线，前端 7 件在此）：① 反馈按钮（不想看/已处理/有用/每天给我看这个；
// ⑩「还要吗」卡按任务 phase=confirm 文案换 不要了/办了，动作不变）② composer.fill
// 派发前异步发 opened（隐式正反馈，失败静默）③ 已隐藏 N 张折叠行 + 恢复 ④ 更新于 HH:MM + 手动刷新（429 提示）
// ⑤ 早晚两批自动生成（{auto:true} + tck.autogen.<ownerId>.<dayKey>.<slot> 键，成功才落键）⑥ 简报暂停行（paused / auto 423，恢复=手动生成）
// ⑦ IntersectionObserver ≥50% 曝光批量 /seen + 常驻主题 pin/unpin。
// 所有新请求带 sessionHeaders()；不新增全局事件（仅复用 card-v2:composer-fill）、不碰页面内部动作函数（走 __tmCardAction 桥）。
// 纯逻辑（routeAction / 渲染 / 降级判断）以 env 注入依赖，可被静态测试直接抽取验证（第八节第 10 条、十三节 13.3）。
import { mountTck, supported } from '/tck/host.mjs';

const TODAY_ENDPOINT = '/api/tomorrow/tck/today';
const TASKS_ENDPOINT = '/api/tomorrow/tasks';
const BUNDLE_PREFIX = '/api/tomorrow/tck/bundle/';
const GENERATE_ENDPOINT = '/api/tomorrow/tck/generate';
const FEEDBACK_ENDPOINT = '/api/tomorrow/tck/feedback';
const SEEN_ENDPOINT = '/api/tomorrow/tck/seen';
const GENERATING_TEXT = '正在整理今天的事…';
const NO_TASK_TEXT = '这张卡缺少任务编号，动作未执行';
const CONFIRM_TEXT = '这条动作需要确认后执行，请稍后在任务列表里操作';
const UNKNOWN_ACTION_TEXT = '这个动作暂不支持执行';
const LIMIT_TEXT = '今天次数用完了';
const PIN_LIMIT_TEXT = '常驻主题最多 3 个';
const PAUSED_TEXT = '好几天没看了，卡片已暂停';
const USEFUL_TEXT = '谢谢反馈，之后会少打扰这类';
const mountedThemes = [];
const autogenInFlight = new Set();
let lastTodayKey = null; // 今天页这批的 dayKey（往期标签算「昨天/前天」用；没读到就按本机日期）
const MAX_TODAY_CARDS = 3; // Today 一批简报 3 张；更早的在下面「往期简报」

/* ---------- 纯逻辑（可抽离单测） ---------- */

function currentTheme() {
  try {
    return document.documentElement.dataset.effective === 'dark' ? 'dark' : 'light';
  } catch (err) { return 'light'; }
}

/* 降级判断：清单形状合法且非空才渲染；否则 tckToday 保持 hidden。 */
function validCards(data) {
  return !!(data && data.object === 'tckCards' && Array.isArray(data.items) && data.items.length > 0);
}

/* 降级判断：环境支持（supported 抛错一律按不支持处理 → 不请求接口）。 */
function hostSupported(fn) {
  try { return typeof fn === 'function' && !!fn(); } catch (err) { return false; }
}

/* 动作分发（第八节第 3/4 条 + 十三节第 2 条；测试口径同第八节第 10 条）。
   env：{ dispatchEvent, CustomEvent, toast, tmCardAction, requestFeedback }；ctx：{ hash }（卡包 hash，宿主 onAction 第二参）。
   - chat.composer.fill：派发 card-v2:composer-fill 前异步发 feedback {hash, action:'opened'}（失败静默、不阻塞填框）；
   - web.open：有 taskId 且动作桥存在 → window.__tmCardAction({taskId,id:taskId},'open',onPending,{deferPopup:true})
     （页面 A3 审批流）；无 taskId 或桥不存在 → toast 拒绝；绝不直接开窗；
   - 未知动作：拒绝并提示。 */
function routeAction(desc, env, ctx) {
  if (!desc || typeof desc !== 'object') return;
  if (desc.action === 'chat.composer.fill') {
    const hash = ctx && ctx.hash ? String(ctx.hash) : '';
    if (hash && typeof env.requestFeedback === 'function') {
      Promise.resolve(env.requestFeedback(hash, 'opened')).catch(function () { /* 失败静默：不阻塞填框 */ });
    }
    env.dispatchEvent(new env.CustomEvent('card-v2:composer-fill', { detail: { payload: desc.payload } }));
    return;
  }
  if (desc.action === 'web.open') {
    const payload = (desc.payload && typeof desc.payload === 'object') ? desc.payload : {};
    const taskId = payload.taskId;
    const run = typeof env.tmCardAction === 'function' ? env.tmCardAction : null;
    if (!taskId || !run) { env.toast(NO_TASK_TEXT); return; }
    run({ taskId: String(taskId), id: String(taskId) }, 'open', function (pending) {
      /* A3 需要确认时先简单提示（本轮不复用 mountCardConfirm，它依赖 .card-v2 DOM）；绝不未确认执行。 */
      if (pending && pending.pendingConfirmation === true) env.toast(CONFIRM_TEXT);
    }, { deferPopup: true });
    return;
  }
  env.toast(UNKNOWN_ACTION_TEXT);
}

/* 更新时间小字：ISO 时间 → 本地 HH:MM（非法输入回空串，不渲染）。 */
function formatHHMM(iso) {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  } catch (err) { return ''; }
}

/* ---------- 十三节渲染与动作（env 注入） ---------- */

/* ⑩ 「还要吗」卡文案判断（cc 文档 #10）：卡片 meta.factIds 含任务、且该任务 phase=confirm 时，
   「不想看」显示成「不要了」、「已处理」显示成「办了」（语义：已处理 = 任务完成；「还要吗」时不想看 = 收起）。
   只改文案，不改反馈动作。phase 只读接口（前端不算）：tasks 列表把 'task:<id>' 映射到 salience.phase。 */
function confirmCardMode(item, taskPhases) {
  if (!taskPhases) return false;
  const ids = item && item.meta && Array.isArray(item.meta.factIds) ? item.meta.factIds : [];
  return ids.some(function (id) { return taskPhases[String(id)] === 'confirm'; });
}

function clearContainer(container) {
  try {
    if (typeof container.replaceChildren === 'function') { container.replaceChildren(); return; }
  } catch (err) {}
  try {
    const kids = Array.isArray(container.children) ? container.children.slice() : [];
    for (const kid of kids) { try { if (typeof kid.remove === 'function') kid.remove(); } catch (err) {} }
    if (Array.isArray(container.children)) container.children.length = 0;
  } catch (err) {}
}

/* 重新拉清单整区重渲染（隐藏行/常驻/暂停/更新时间都取最新）。 */
function refreshTck(container, env) {
  clearContainer(container);
  return renderTckArea(container, env);
}

/* 手动生成（空体 = 用户主动，同时恢复暂停）：200 → 重拉清单；429 → 提示次数用完。 */
function manualGenerateAndRefresh(container, env) {
  if (typeof env.manualGenerate !== 'function') return;
  Promise.resolve(env.manualGenerate()).then(function (res) {
    if (!res) return;
    if (res.status === 429) { if (typeof env.toast === 'function') env.toast(LIMIT_TEXT); return; }
    if (res.status === 200 && res.data && res.data.object === 'tckCards' && typeof env.refreshTck === 'function') {
      return env.refreshTck(container, env);
    }
  }).catch(function (err) { recordError(env.warn, container, err); });
}

/* 反馈统一出口（PF-02 呈现→反馈审计 2026-12-08）：200 → 重拉清单（onOk 可覆盖）；409 → 提示上限；
   5xx / 网络错误（status 0 或 Promise reject）→ toast + **同一请求体幂等重试一次**（dismiss/done/pin 服务端幂等）；
   重试仍失败 / 其它非 200 → 明确 toast「没送出去、这条没改」，绝不静默、绝不假装成功。
   成功后同步刷新主链今天页（window.__tmRefreshMain，页面提供时）。 */
const FEEDBACK_RETRY_TEXT = '网络不稳，反馈没送到，正在自动重试…';
const FEEDBACK_FAIL_TEXT = '反馈没送出去：网络不稳（这条没有改），请再点一次';
const FEEDBACK_HTTP_TEXT = '反馈没成功（HTTP {status}），这条没有改，请稍后重试';
function feedbackThen(container, env, body, opts) {
  opts = opts || {};
  if (typeof env.postFeedback !== 'function') return;
  let attempt = 0;
  function toast(text) { if (typeof env.toast === 'function') env.toast(text); }
  function finishOk(res) {
    if (typeof opts.onOk === 'function') opts.onOk(res);
    else if (typeof env.refreshTck === 'function') env.refreshTck(container, env);
    try { if (typeof window !== 'undefined' && typeof window.__tmRefreshMain === 'function') window.__tmRefreshMain(['page-today']); } catch (err) {}
  }
  function post() {
    attempt++;
    let request;
    try { request = Promise.resolve(env.postFeedback(body)); } catch (err) { request = Promise.reject(err); }
    request.then(function (res) {
      if (res && res.status === 200) { finishOk(res); return null; }
      if (res && res.status === 409) { toast(opts.limitText || LIMIT_TEXT); return null; }
      const failure = new Error('feedback ' + (res ? res.status : 'network'));
      failure.feedbackStatus = res ? res.status : 0;
      throw failure;
    }).catch(function (err) {
      const status = err && typeof err.feedbackStatus === 'number' ? err.feedbackStatus : 0;
      const retryable = status === 0 || status >= 500;
      if (retryable && attempt < 2) { toast(FEEDBACK_RETRY_TEXT); return post(); }
      recordError(env.warn, container, err);
      if (!retryable && status > 0) { toast(FEEDBACK_HTTP_TEXT.replace('{status}', String(status))); return; }
      toast(FEEDBACK_FAIL_TEXT);
    });
  }
  post();
}

function dismissCard(container, env, item) { feedbackThen(container, env, { hash: item.hash, action: 'dismiss' }); }
function doneCard(container, env, item) { feedbackThen(container, env, { hash: item.hash, action: 'done' }); }
function usefulCard(container, env, item) {
  feedbackThen(container, env, { hash: item.hash, action: 'useful' }, {
    onOk: function () {
      if (typeof env.toast === 'function') env.toast(USEFUL_TEXT);
      if (typeof env.refreshTck === 'function') env.refreshTck(container, env);
    },
  });
}
function pinCard(container, env, item) { feedbackThen(container, env, { hash: item.hash, action: 'pin' }, { limitText: PIN_LIMIT_TEXT }); }
function restoreHidden(container, env, h) { feedbackThen(container, env, { hash: h.hash, action: 'restore' }); }
function unpinChip(container, env, pin) { feedbackThen(container, env, { action: 'unpin', pinId: pin.id }); }

/* 十三节第 6 条：暂停行（好几天没看了，卡片已暂停 · 恢复）。恢复 = 手动 generate（空体，同时解除暂停）。 */
function renderPausedRow(container, env) {
  const row = env.createElement('div');
  row.className = 'tck-paused';
  const text = env.createElement('span');
  text.className = 'tck-paused-text';
  text.textContent = PAUSED_TEXT;
  row.appendChild(text);
  if (typeof env.manualGenerate === 'function') {
    const btn = env.createElement('button');
    btn.className = 'tck-mini-btn';
    btn.textContent = '恢复';
    btn.onclick = function () { manualGenerateAndRefresh(container, env); };
    row.appendChild(btn);
  }
  container.appendChild(row);
}

/* 十三节第 4/7 条：头部「更新于 HH:MM」+ 刷新 + 常驻主题 chips（× = unpin）。 */
function renderHeader(container, data, env) {
  const pins = Array.isArray(data.pins) ? data.pins : [];
  const timeText = data.updatedAt ? formatHHMM(data.updatedAt) : '';
  const showRefresh = typeof env.manualGenerate === 'function';
  if (!timeText && !showRefresh && !pins.length) return;
  const head = env.createElement('div');
  head.className = 'tck-head';
  if (timeText) {
    const t = env.createElement('span');
    t.className = 'tck-updated';
    t.textContent = '更新于 ' + timeText;
    head.appendChild(t);
  }
  if (showRefresh) {
    const btn = env.createElement('button');
    btn.className = 'tck-mini-btn tck-refresh';
    btn.textContent = '刷新';
    btn.onclick = function () { manualGenerateAndRefresh(container, env); };
    head.appendChild(btn);
  }
  for (const pin of pins) {
    const chip = env.createElement('span');
    chip.className = 'tck-pin-chip';
    const label = env.createElement('span');
    label.className = 'tck-pin-title';
    label.textContent = '常驻 · ' + (pin.title || '');
    chip.appendChild(label);
    if (typeof env.postFeedback === 'function') {
      const x = env.createElement('button');
      x.className = 'tck-mini-btn tck-pin-x';
      x.textContent = '×';
      x.onclick = function () { unpinChip(container, env, pin); };
      chip.appendChild(x);
    }
    head.appendChild(chip);
  }
  container.appendChild(head);
}

/* 十三节第 1/7 条：卡下小按钮（不想看/已处理/有用/每天给我看这个）。shadow host 的 light DOM 不渲染，
   按钮行放在卡的 wrapper 上（wrapper 仅在有反馈能力时创建，测试无 postFeedback 时结构不变）。
   ⑩：「还要吗」卡（meta.factIds 里任务 phase=confirm）文案换成 不要了/办了，动作仍是 dismiss/done。 */
/* area = 整个今天卡区容器：反馈后重拉清单要重渲染的是整区，不是这张卡的 wrapper
   （cc 2026-12-06 修：此前传 wrap，整区被渲染进卡片内部，头部/卡片层层叠加）。 */
function renderCardFooter(wrap, item, env, area, taskPhases) {
  if (typeof env.postFeedback !== 'function') return;
  const target = area || wrap;
  const row = env.createElement('div');
  row.className = 'tck-card-actions';
  const add = function (text, onClick) {
    const btn = env.createElement('button');
    btn.className = 'tck-mini-btn';
    btn.textContent = text;
    btn.onclick = onClick;
    row.appendChild(btn);
  };
  const confirm = confirmCardMode(item, taskPhases);
  add(confirm ? '不要了' : '不想看', function () { dismissCard(target, env, item); });
  add(confirm ? '办了' : '已处理', function () { doneCard(target, env, item); });
  add('有用', function () { usefulCard(target, env, item); });
  add('每天给我看这个', function () { pinCard(target, env, item); });
  wrap.appendChild(row);
}

/* 十三节第 3 条：已隐藏 N 张折叠行（默认收起），展开列标题 + 恢复按钮。 */
function renderHiddenRow(container, data, env) {
  const hidden = Array.isArray(data.hidden) ? data.hidden.filter(function (h) { return h && h.hash; }) : [];
  if (!hidden.length) return;
  const wrap = env.createElement('div');
  wrap.className = 'tck-hidden';
  const toggle = env.createElement('button');
  toggle.className = 'tck-hidden-toggle';
  toggle.textContent = '已隐藏 ' + hidden.length + ' 张';
  const list = env.createElement('div');
  list.className = 'tck-hidden-list';
  list.hidden = true;
  let open = false;
  toggle.onclick = function () {
    open = !open;
    toggle.textContent = open ? '收起' : ('已隐藏 ' + hidden.length + ' 张');
    list.hidden = !open;
  };
  wrap.appendChild(toggle);
  for (const h of hidden) {
    const item = env.createElement('div');
    item.className = 'tck-hidden-item';
    const title = env.createElement('span');
    title.className = 'tck-hidden-title';
    title.textContent = h.title || String(h.hash || '').slice(0, 12) || '卡片';
    item.appendChild(title);
    if (typeof env.postFeedback === 'function') {
      const restore = env.createElement('button');
      restore.className = 'tck-mini-btn';
      restore.textContent = '恢复';
      restore.onclick = function () { restoreHidden(container, env, h); };
      item.appendChild(restore);
    }
    list.appendChild(item);
  }
  wrap.appendChild(list);
  container.appendChild(wrap);
}

/* ⑫ 已办卡（后端 tck/today 返回 settled.resolved：任务已办完的卡从 items 移到这里）：
   卡区底部一行「已办：<卡名> ✓」（多张并列）。title 缺失回退 hash 前 12 位。 */
function resolvedNames(data) {
  return (Array.isArray(data && data.resolved) ? data.resolved : []).map(function (r) {
    return (r && (r.title || String(r.hash || '').slice(0, 12))) || '卡片';
  }).filter(Boolean);
}
function renderResolvedRow(container, data, env) {
  const names = resolvedNames(data);
  if (!names.length) return;
  const row = env.createElement('div');
  row.className = 'tck-resolved';
  row.textContent = '已办：' + names.join('、') + ' ✓';
  container.appendChild(row);
}

/* 十三节第 7 条：曝光上报接线——env.observeSeen 为浏览器实现（IntersectionObserver ≥50%，
   去重后一次加载最多发一次 /seen，≤20 个 hash）。测试注入假实现即可断言注册。 */
function watchSeen(container, items, env) {
  if (!Array.isArray(items) || !items.length) return;
  const hashes = items.map(function (i) { return i && i.hash ? String(i.hash) : ''; }).filter(Boolean);
  if (!hashes.length) return;
  if (typeof env.observeSeen !== 'function') return;
  try { env.observeSeen(container, hashes); } catch (err) {}
}

/* ---------- 浏览器接线 ---------- */

function toastImpl(text) {
  try {
    const el = document.createElement('div');
    el.className = 'tck-toast';
    el.textContent = String(text);
    document.body.appendChild(el);
    setTimeout(function () { try { el.remove(); } catch (e) {} }, 2600);
  } catch (e) {}
}

function actionEnv() {
  return {
    dispatchEvent: function (ev) { document.dispatchEvent(ev); },
    CustomEvent: CustomEvent,
    toast: toastImpl,
    tmCardAction: (typeof window !== 'undefined' && typeof window.__tmCardAction === 'function') ? window.__tmCardAction : null,
    requestFeedback: function (hash, action) { postFeedback({ hash: hash, action: action }).catch(function () { return null; }); },
  };
}

/* 只记录（console + 卡位标记），宿主已在卡内显示 summary 兜底（第八节第 6 条）。 */
function recordError(warn, slot, err) {
  const text = err && err.message ? String(err.message) : (err && err.code ? String(err.code) : String(err || 'error'));
  try { warn('[tck-today]', text); } catch (e) {}
  if (slot && slot.dataset) { try { slot.dataset.tckError = text.slice(0, 200); } catch (e) {} }
}

function ensureStyle() {
  try {
    if (document.head && !document.getElementById('tck-css')) {
      const link = document.createElement('link');
      link.id = 'tck-css';
      link.rel = 'stylesheet';
      link.href = '/tck/tck.css';
      document.head.appendChild(link);
    }
  } catch (e) {}
}

/* 会话口径与页面一致：X-Requested-With: fetch + 演示会话 token（账号模式走 Cookie）。
   404（开关关）与非 200 一律返回 null → 保持 hidden（第八节第 2 条）。token 每次加载取一次，供清单/生成/取包/反馈/曝光共用。 */
let sessionTokenPromise = null;
function sessionHeaders() {
  if (!sessionTokenPromise && typeof window !== 'undefined' && typeof window.__tmSessionToken === 'function') sessionTokenPromise = window.__tmSessionToken(); // 12-10：与页面共用一份会话令牌
  if (!sessionTokenPromise) {
    sessionTokenPromise = fetch('/api/tomorrow/session', { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r && r.ok ? r.json().catch(function () { return null; }) : null; })
      .then(function (j) { return (j && j.token) || null; })
      .catch(function () { return null; });
  }
  return sessionTokenPromise.then(function (token) {
    const headers = { 'X-Requested-With': 'fetch' };
    if (token) headers['x-p5-session'] = token;
    return headers;
  });
}

let tckDisabled = false; /* 本会话已确认开关关（404）：不再重复请求，刷新页面重新探测 */
async function fetchTodayCards() {
  if (tckDisabled) return null;
  const headers = await sessionHeaders();
  const res = await fetch(TODAY_ENDPOINT, { credentials: 'same-origin', headers });
  if (res && res.status === 404) { tckDisabled = true; return null; }
  if (!res || !res.ok) return null;
  try { return await res.json(); } catch (err) { return null; }
}

/* ⑩ 只读任务 phase（前端不算 salience）：tasks 列表 → { 'task:<id>': salience.phase }。
   读失败/无 salience 返回 null，文案回退原样（不想看/已处理）。 */
async function fetchTaskPhases() {
  const headers = await sessionHeaders();
  const res = await fetch(TASKS_ENDPOINT + '?limit=50', { credentials: 'same-origin', headers });
  if (!res || !res.ok) return null;
  try {
    const j = await res.json();
    const items = j && Array.isArray(j.items) ? j.items : null;
    if (!items) return null;
    const map = {};
    for (const t of items) {
      if (t && t.id && t.salience && typeof t.salience.phase === 'string') map['task:' + t.id] = t.salience.phase;
    }
    return map;
  } catch (err) { return null; }
}

/* 取包必须带会话头（宿主 mountTck({url}) 内部 fetch 不带 x-p5-session，会 401）：自己取 ArrayBuffer 交给宿主。 */
async function fetchBundle(hash) {
  const headers = await sessionHeaders();
  const res = await fetch(BUNDLE_PREFIX + encodeURIComponent(hash), { credentials: 'same-origin', headers });
  if (!res || !res.ok) throw Object.assign(new Error('取包失败 ' + (res ? res.status : 'network')), { code: 'tck.fetch' });
  return res.arrayBuffer();
}

/* 十三节新增请求统一走这里：POST + sessionHeaders()，返回 {status, data}（网络失败 status=0）。 */
async function apiPost(path, body) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, await sessionHeaders());
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify(body || {}) });
  let data = null;
  try { data = res && res.ok ? await res.json().catch(function () { return null; }) : null; } catch (err) {}
  return { status: res ? res.status : 0, data };
}

function postFeedback(body) { return apiPost(FEEDBACK_ENDPOINT, body); }

function markSeen(hashes) { apiPost(SEEN_ENDPOINT, { hashes: hashes }).catch(function () {}); }

/* 十三节第 7 条：IntersectionObserver（阈值 0.5 = 卡片 ≥50% 可见），15s 观察窗内去重收集，
   一次加载最多发一次 /seen（≤20）。 */
function observeSeen(container, hashes) {
  try {
    if (typeof IntersectionObserver !== 'function' || !container || typeof container.querySelectorAll !== 'function') return;
    const visible = new Set();
    let sent = false;
    const observer = new IntersectionObserver(function (entries) {
      for (const entry of entries) {
        const hash = entry.target && entry.target.dataset ? entry.target.dataset.tckHash : '';
        if (!hash) continue;
        if (entry.isIntersecting) visible.add(hash);
      }
    }, { threshold: 0.5 });
    const slots = container.querySelectorAll('.tck-slot');
    for (const slot of slots) { observer.observe(slot); }
    setTimeout(function () {
      try { observer.disconnect(); } catch (err) {}
      if (!sent && visible.size) { sent = true; markSeen(Array.from(visible).slice(0, 20)); }
    }, 15000);
  } catch (err) {}
}

/* 十三节第 5 条：早晚两批自动生成。键 tck.autogen.<ownerId>.<dayKey>.<currentSlot>
   （每账号每天每批最多一次；无账号模式用 local）。只有服务端确认生成成功（200）才落键，
   423 暂停 / 409 正在生成 / 429 次数满 / 5xx / 断网都不算已生成，下次进页还能重试。
   请求体 {auto:true}。返回 {status, data}：status 0 = 该批已生成过或正在生成。 */
function autogenOwner() {
  try {
    return document.documentElement.dataset.authOwner || localStorage.getItem('tm-owner') || 'local';
  } catch (err) { return 'local'; }
}
async function requestGenerate(dayKey, currentSlot) {
  const key = 'tck.autogen.' + autogenOwner() + '.' + (dayKey || '') + '.' + (currentSlot || '');
  try {
    if (localStorage.getItem(key)) return { status: 0, data: null };
  } catch (err) {}
  if (autogenInFlight.has(key)) return { status: 0, data: null };
  autogenInFlight.add(key);
  try {
    const result = await apiPost(GENERATE_ENDPOINT, { auto: true });
    if (result && result.status === 200) {
      try { localStorage.setItem(key, '1'); } catch (err) {}
    }
    return result;
  } finally {
    autogenInFlight.delete(key);
  }
}

/* 手动生成（空体）：用户主动 → 同时恢复暂停；429 由调用方提示「今天次数用完了」。 */
function manualGenerate() { return apiPost(GENERATE_ENDPOINT, {}); }

async function mountOne(slot, item, env) {
  const source = typeof env.fetchBundle === 'function'
    ? { bundle: await env.fetchBundle(item.hash) }
    : { url: BUNDLE_PREFIX + item.hash };
  const handle = await env.mountTck(slot, {
    ...source,
    expectHash: item.hash,
    theme: currentTheme(),
    onAction: function (desc, ctx) { routeAction(desc, actionEnv(), { hash: ctx && ctx.hash ? String(ctx.hash) : '' }); },
    onError: function (err) { recordError(env.warn, slot, err); },
  });
  if (handle && typeof handle.setTheme === 'function') mountedThemes.push(handle.setTheme);
}

/* 渲染今天卡区。env：{ supported, fetchTodayCards, mountTck, createElement, warn, requestGenerate,
   manualGenerate, postFeedback, refreshTck, toast, observeSeen }（测试注入）。
   降级：supported 为假（不请求接口）/ 接口失败 / mountTck 抛错 → 该卡不显示或整块 hidden（第八节第 6 条）。
   十三节第 5/6 条：items 空或 slot≠currentSlot → 自动生成一次（auto，尊重暂停 423）；paused → 暂停行。 */
/* 渲染代次（cc 2026-12-06 修重复叠加）：反馈/刷新/首屏的多次渲染会并发（各自 await 取清单、逐卡挂载），
   旧一轮的 append 会叠在新一轮后面（实测：头部 3 行、卡 3→4）。每轮领一个代次，await 之后发现已不是最新就停手；
   真正开始落 DOM 前再清一次容器（refreshTck 先清、这里再清，二者都保留）。 */
const renderGen = new WeakMap();
async function renderTckArea(container, env) {
  if (!hostSupported(env.supported)) return;
  const gen = (renderGen.get(container) || 0) + 1;
  renderGen.set(container, gen);
  const stale = function () { return renderGen.get(container) !== gen; };
  let data = await env.fetchTodayCards();
  if (stale()) return;
  if (!data || data.object !== 'tckCards' || !Array.isArray(data.items)) return;

  const needsBatch = data.items.length === 0 || (data.currentSlot ? data.slot !== data.currentSlot : false);
  if (needsBatch && !data.paused && typeof env.requestGenerate === 'function') {
    const note = env.createElement('p');
    note.className = 'tck-generating';
    note.textContent = GENERATING_TEXT;
    container.hidden = false;
    container.appendChild(note);
    let made = { status: 0, data: null };
    try { made = (await env.requestGenerate(data.dayKey, data.currentSlot || '')) || { status: 0, data: null }; }
    catch (err) { recordError(env.warn, container, err); }
    try { note.remove(); } catch (e) {}
    // 423 暂停：标记后往下走，已有的卡照常显示（暂停行由下面统一画）
    if (made && made.status === 423) data = Object.assign({}, data, { paused: true });
    if (stale()) return;
    if (made && made.status === 200) {
      data = await env.fetchTodayCards();
      if (stale()) return;
      if (!data || data.object !== 'tckCards' || !Array.isArray(data.items)) { container.hidden = true; return; }
    } else if (!data.items.length && !(Array.isArray(data.hidden) && data.hidden.length) && !data.paused && !resolvedNames(data).length) {
      // 没生成出新批（422 无题 / 409 预生成正在跑 / 429 次数满）：手上已有的卡（如早批）照常显示，只有什么都没有才收起（cc 2026-12-06）；
      // ⑫ 卡全办完只剩「已办」行时也不整块收掉（task12）
      container.hidden = true;
      return;
    }
    // 生成没出新卡但有已隐藏的卡（用户把卡全点掉了）：仍显示"已隐藏 N 张 / 恢复"，不整块消失（cc 2026-12-06）
  }

  if (!data.items.length) {
    const hiddenCount = Array.isArray(data.hidden) ? data.hidden.length : 0;
    const resolvedCount = resolvedNames(data).length;
    if (!data.paused && !hiddenCount && !resolvedCount) return;
    clearContainer(container);
    container.hidden = false;
    if (data.paused) renderPausedRow(container, env);
    if (hiddenCount) { renderHeader(container, data, env); renderHiddenRow(container, data, env); }
    if (resolvedCount) renderResolvedRow(container, data, env);
    return;
  }
  clearContainer(container);
  container.hidden = false;
  if (data.paused) renderPausedRow(container, env);
  renderHeader(container, data, env);
  let taskPhases = null;
  if (typeof env.fetchTaskPhases === 'function') {
    try { taskPhases = await env.fetchTaskPhases(); } catch (err) {}
    if (stale()) return;
  }
  lastTodayKey = (data && data.dayKey) || lastTodayKey;
  const shownItems = data.items.slice(0, MAX_TODAY_CARDS); // 对齐 Today：一批简报最多 3 张（多的没有批次号的旧记录不挤上来）
  for (const item of shownItems) {
    const withFooter = typeof env.postFeedback === 'function';
    const wrap = withFooter ? env.createElement('div') : null;
    if (wrap) wrap.className = 'tck-card';
    const slot = env.createElement('div');
    slot.className = 'tck-slot';
    try { slot.dataset.tckHash = item.hash; } catch (e) {}
    if (wrap) { wrap.appendChild(slot); container.appendChild(wrap); }
    else container.appendChild(slot);
    try {
      await mountOne(slot, item, env);
      if (stale()) { try { (wrap || slot).remove(); } catch (e) {} return; }
      if (wrap) renderCardFooter(wrap, item, env, container, taskPhases);
    } catch (err) {
      recordError(env.warn, slot, err);
      try { (wrap || slot).remove(); } catch (e) {}
    }
  }
  renderHiddenRow(container, data, env);
  renderResolvedRow(container, data, env);
  watchSeen(container, shownItems, env);
}


/* ---------- 往期简报（12-10，对齐 Today「昨天 · 晚间简报」）：今天卡下面按批次列最近几批；
   默认收起只露「昨天 · 晚间简报 · 3 张」+ 标题，点开才挂载卡片（不一次加载一堆卡包）。只读：不带反馈按钮。 ---------- */
const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];
function historyLabel(batch, todayKey) {
  const slot = batch && batch.slot === 'evening' ? '晚间简报' : batch && batch.slot === 'morning' ? '早间简报' : '简报';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((batch && batch.dayKey) || ''));
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(todayKey || ''));
  if (!m) return slot;
  const at = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const diff = t ? Math.round((Date.UTC(+t[1], +t[2] - 1, +t[3]) - at) / 864e5) : null;
  const day = diff === 0 ? '今天' : diff === 1 ? '昨天' : diff === 2 ? '前天' : (+m[2]) + ' 月 ' + (+m[3]) + ' 日 · 周' + WEEK_CN[new Date(at).getUTCDay()];
  return day + ' · ' + slot;
}
// 读 DSH 的稳定契约 GET /api/tomorrow/tck/batches（docs/plan/TCK-BATCHES-CONTRACT-20261210.md）：按 (dayKey, slot) 成期、keyset 游标翻页
function localDayKey() { const d = new Date(); const p = function (n) { return String(n).padStart(2, '0'); }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
const BATCHES_ENDPOINT = '/api/tomorrow/tck/batches';
async function fetchBatches(limit, cursor) {
  if (tckDisabled) return null;
  const headers = await sessionHeaders();
  const url = BATCHES_ENDPOINT + '?limit=' + limit + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
  const res = await fetch(url, { credentials: 'same-origin', headers });
  if (res && res.status === 404) { tckDisabled = true; return null; }
  if (!res || !res.ok) return null;
  try { const j = await res.json(); return j && j.object === 'tckBatches' ? j : null; } catch (err) { return null; }
}
/** 契约 → 页面：跳过今天页正在显示的那期（current），被点「不想看/已处理」的卡不再出现，空期不列 */
function historyBatches(items) {
  return (Array.isArray(items) ? items : []).filter(function (b) { return b && !b.current && Array.isArray(b.cards); })
    .map(function (b) { return { dayKey: b.dayKey, slot: b.slot, batchId: b.batchId, items: b.cards.filter(function (c) { return c && c.hash && !c.hidden; }).slice(0, MAX_TODAY_CARDS) }; }) // 往期每期也按 3 张封顶（与今天同口径）
    .filter(function (b) { return b.items.length; });
}
const HISTORY_PAGE = 6; // 一页 6 期（约 3 天）；越往前越多就点「更早的简报」接着往下翻，每期都标日期
function historyBlock(b, env) {
  const d = document.createElement('details');
  d.className = 'tck-hist';
  const sum = document.createElement('summary');
  const lab = document.createElement('span'); lab.className = 'tck-hist-label'; lab.textContent = historyLabel(b, lastTodayKey || localDayKey());
  const cnt = document.createElement('span'); cnt.className = 'tck-hist-count'; cnt.textContent = b.items.length + ' 张';
  const titles = document.createElement('span'); titles.className = 'tck-hist-titles';
  titles.textContent = b.items.map(function (i) { return i.title || ''; }).filter(Boolean).join(' · ');
  sum.appendChild(lab); sum.appendChild(cnt); sum.appendChild(titles);
  d.appendChild(sum);
  const list = document.createElement('div'); list.className = 'tck-hist-cards';
  d.appendChild(list);
  d.addEventListener('toggle', function () {
    if (!d.open || d.dataset.mounted) return;
    d.dataset.mounted = '1';
    b.items.forEach(function (item) {
      const slot = document.createElement('div');
      slot.className = 'tck-slot';
      try { slot.dataset.tckHash = item.hash; } catch (e) {}
      list.appendChild(slot);
      mountOne(slot, item, env).catch(function (err) { recordError(env.warn, slot, err); try { slot.remove(); } catch (e) {} });
    });
  });
  return d;
}
function historyMore(box, env, cursor) {
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'tck-hist-more';
  more.textContent = '更早的简报';
  more.addEventListener('click', function () {
    more.disabled = true; more.textContent = '读取中…';
    fetchBatches(HISTORY_PAGE, cursor).then(function (data) {
      if (!data) throw new Error('batches');
      more.remove();
      historyBatches(data.items).forEach(function (b) { box.appendChild(historyBlock(b, env)); });
      if (data.hasMore && data.nextCursor) box.appendChild(historyMore(box, env, data.nextCursor));
    }).catch(function () { more.disabled = false; more.textContent = '更早的简报'; });
  });
  return more;
}
async function renderHistory(env) {
  if (typeof document === 'undefined') return;
  const page = document.getElementById('page-today');
  if (!page) return;
  let box = document.getElementById('tckHistory');
  if (!box) {
    box = document.createElement('section');
    box.id = 'tckHistory';
    box.className = 'tck-history';
    box.setAttribute('aria-label', '往期简报');
    const more = document.getElementById('todayMore');
    page.insertBefore(box, more || null);
  }
  const data = await fetchBatches(HISTORY_PAGE + 1, null).catch(function () { return null; }); // +1：今天那期占一个位
  const batches = data ? historyBatches(data.items) : [];
  if (!batches.length) { box.hidden = true; return; }
  const key = JSON.stringify(batches.map(function (b) { return b.batchId + ':' + b.items.length; }));
  if (box.dataset.key === key) return; // 没变化不重画（展开着的、已翻出来的更早几期都不被收起）
  box.dataset.key = key;
  box.hidden = false;
  box.textContent = '';
  const h = document.createElement('h2');
  h.className = 'sec-title';
  h.textContent = '往期简报';
  box.appendChild(h);
  batches.forEach(function (b) { box.appendChild(historyBlock(b, env)); });
  if (data.hasMore && data.nextCursor) box.appendChild(historyMore(box, env, data.nextCursor));
}

function applyTheme(theme) {
  for (const setTheme of mountedThemes) { try { setTheme(theme); } catch (e) {} }
}

/* 主题跟随（第八节第 5 条）：初始从 data-effective 读，变化经 MutationObserver 调各卡 setTheme。 */
function watchTheme() {
  try {
    const root = document.documentElement;
    if (typeof MutationObserver !== 'function') return;
    new MutationObserver(function () {
      applyTheme(root.dataset.effective === 'dark' ? 'dark' : 'light');
    }).observe(root, { attributes: true, attributeFilter: ['data-effective'] });
  } catch (e) {}
}

function browserEnv() {
  return {
    supported: supported,
    fetchTodayCards: fetchTodayCards,
    fetchTaskPhases: fetchTaskPhases,
    fetchBundle: fetchBundle,
    requestGenerate: requestGenerate,
    manualGenerate: manualGenerate,
    postFeedback: postFeedback,
    refreshTck: refreshTck,
    toast: toastImpl,
    mountTck: mountTck,
    createElement: function (tag) { return document.createElement(tag); },
    warn: function (tag, msg) { try { console.warn(tag, msg); } catch (e) {} },
    observeSeen: observeSeen,
  };
}

function init() {
  const container = document.getElementById('tckToday');
  if (!container) return;
  ensureStyle();
  watchTheme();
  renderTckArea(container, browserEnv()).catch(function (err) { recordError(browserEnv().warn, container, err); })
    .then(function () { return renderHistory(browserEnv()); }).catch(function () {}); // 往期简报排在今天卡之后读（标签要今天的 dayKey；读失败就不显示）
  watchTckRefresh(container, browserEnv());
}

/* PF-01（呈现→反馈审计 2026-12-08）：今天卡（TCK 区）跨设备/后台更新同步——
   可见时每 45s 轻量比对一次清单，窗口聚焦/回前台立即比对；有变化才整区重渲染（没变化不重绘，避免打扰）。
   只动本卡区，不碰主链页面内部函数（fail-closed 口径不变）。 */
function watchTckRefresh(container, env) {
  let lastKey = '';
  const keyOf = function (data) {
    try {
      if (!data || data.object !== 'tckCards') return lastKey;
      return JSON.stringify([
        (data.items || []).map(function (i) { return i && i.hash; }),
        (data.hidden || []).map(function (h) { return h && h.hash; }),
        (data.resolved || []).map(function (r) { return r && (r.hash || r.title); }),
        !!data.paused, data.updatedAt || '',
      ]);
    } catch (err) { return lastKey; }
  };
  const refresh = function () {
    try { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return; } catch (err) { return; }
    Promise.resolve(env.fetchTodayCards()).then(function (data) {
      const next = keyOf(data);
      if (next === lastKey || !next) return null;
      lastKey = next;
      renderHistory(env).catch(function () {}); // 新一批出来后，上一批落进往期
      return refreshTck(container, env);
    }).catch(function () { /* 读失败保持现状，下轮再试 */ });
  };
  try { window.addEventListener('focus', refresh); } catch (err) {}
  try { document.addEventListener('visibilitychange', refresh); } catch (err) {}
  setInterval(refresh, 45000);
  return refresh;
}

if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
