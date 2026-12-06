// public/tck/today-tck.js —— 今天页 TCK 区（任务卡⑪，按任务卡第八节 cc 审阅实现）。
// 二·补规则：全部逻辑放 public/tck/；tomorrow.html 只保留钩子（import map / #tckToday 容器 / 本模块脚本
// + web.open 的 A3 动作桥一行）。本文件不调用页面内部函数、绝不直接开窗（fail-closed）。
// 纯逻辑（routeAction / 降级判断）以 env 注入依赖，可被静态测试直接抽取验证（第八节第 10 条）。
import { mountTck, supported } from '/tck/host.mjs';

const TODAY_ENDPOINT = '/api/tomorrow/tck/today';
const BUNDLE_PREFIX = '/api/tomorrow/tck/bundle/';
const GENERATE_ENDPOINT = '/api/tomorrow/tck/generate';
const GENERATING_TEXT = '正在整理今天的事…';
const NO_TASK_TEXT = '这张卡缺少任务编号，动作未执行';
const CONFIRM_TEXT = '这条动作需要确认后执行，请稍后在任务列表里操作';
const UNKNOWN_ACTION_TEXT = '这个动作暂不支持执行';
const mountedThemes = [];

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

/* 动作分发（第八节第 3/4 条 + 第 10 条测试口径）。env：{ dispatchEvent, CustomEvent, toast, tmCardAction }。
   - chat.composer.fill：直接派发 card-v2:composer-fill（tomorrow.html 已有监听器，切对话页+填输入框）；
   - web.open：有 taskId 且动作桥存在 → window.__tmCardAction({taskId,id:taskId},'open',onPending,{deferPopup:true})
     （页面 A3 审批流）；无 taskId 或桥不存在 → toast 拒绝；绝不直接开窗；
   - 未知动作：拒绝并提示。 */
function routeAction(desc, env) {
  if (!desc || typeof desc !== 'object') return;
  if (desc.action === 'chat.composer.fill') {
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
   404（开关关）与非 200 一律返回 null → 保持 hidden（第八节第 2 条）。token 每次加载取一次，供清单/生成/取包共用。 */
let sessionTokenPromise = null;
function sessionHeaders() {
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

async function fetchTodayCards() {
  const headers = await sessionHeaders();
  const res = await fetch(TODAY_ENDPOINT, { credentials: 'same-origin', headers });
  if (!res || !res.ok) return null;
  try { return await res.json(); } catch (err) { return null; }
}

/* 取包必须带会话头（宿主 mountTck({url}) 内部 fetch 不带 x-p5-session，会 401）：自己取 ArrayBuffer 交给宿主。 */
async function fetchBundle(hash) {
  const headers = await sessionHeaders();
  const res = await fetch(BUNDLE_PREFIX + encodeURIComponent(hash), { credentials: 'same-origin', headers });
  if (!res || !res.ok) throw Object.assign(new Error('取包失败 ' + (res ? res.status : 'network')), { code: 'tck.fetch' });
  return res.arrayBuffer();
}

/* 当天还没有卡：触发一次 AI 生成（同步，约 5–15 秒）。每个浏览器每天最多自动触发一次，避免反复消耗每日次数。 */
async function requestGenerate(dayKey) {
  const key = 'tck.autogen.' + (dayKey || '');
  try { if (localStorage.getItem(key)) return null; localStorage.setItem(key, '1'); } catch (e) {}
  const headers = Object.assign({ 'Content-Type': 'application/json' }, await sessionHeaders());
  const res = await fetch(GENERATE_ENDPOINT, { method: 'POST', credentials: 'same-origin', headers, body: '{}' });
  if (!res || !res.ok) return null;
  try { return await res.json(); } catch (err) { return null; }
}

async function mountOne(slot, item, env) {
  const source = typeof env.fetchBundle === 'function'
    ? { bundle: await env.fetchBundle(item.hash) }
    : { url: BUNDLE_PREFIX + item.hash };
  const handle = await env.mountTck(slot, {
    ...source,
    expectHash: item.hash,
    theme: currentTheme(),
    onAction: function (desc) { routeAction(desc, actionEnv()); },
    onError: function (err) { recordError(env.warn, slot, err); },
  });
  if (handle && typeof handle.setTheme === 'function') mountedThemes.push(handle.setTheme);
}

/* 渲染今天卡区。env：{ supported, fetchTodayCards, mountTck, createElement, warn }（测试注入）。
   降级：supported 为假（不请求接口）/ 接口失败 / mountTck 抛错 → 该卡不显示或整块 hidden（第八节第 6 条）。 */
async function renderTckArea(container, env) {
  if (!hostSupported(env.supported)) return;
  let data = await env.fetchTodayCards();
  /* 清单可用但今天还没卡 → 自动生成一次（env.requestGenerate 缺省 = 不生成，测试与降级路径不受影响） */
  if (!validCards(data) && data && data.object === 'tckCards' && typeof env.requestGenerate === 'function') {
    const note = env.createElement('p');
    note.className = 'tck-generating';
    note.textContent = GENERATING_TEXT;
    container.hidden = false;
    container.appendChild(note);
    let made = null;
    try { made = await env.requestGenerate(data.dayKey); } catch (err) { recordError(env.warn, container, err); }
    try { note.remove(); } catch (e) {}
    data = validCards(made) ? made : null;
    if (!data) { container.hidden = true; return; }
  }
  if (!validCards(data)) return;
  container.hidden = false;
  for (const item of data.items) {
    const slot = env.createElement('div');
    slot.className = 'tck-slot';
    container.appendChild(slot);
    try {
      await mountOne(slot, item, env);
    } catch (err) {
      recordError(env.warn, slot, err);
      try { slot.remove(); } catch (e) {}
    }
  }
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
    fetchBundle: fetchBundle,
    requestGenerate: requestGenerate,
    mountTck: mountTck,
    createElement: function (tag) { return document.createElement(tag); },
    warn: function (tag, msg) { try { console.warn(tag, msg); } catch (e) {} },
  };
}

function init() {
  const container = document.getElementById('tckToday');
  if (!container) return;
  ensureStyle();
  watchTheme();
  renderTckArea(container, browserEnv()).catch(function (err) { recordError(browserEnv().warn, container, err); });
}

if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
