#!/usr/bin/env node
'use strict';
/* user-walk.cjs — 第七轮 Today-Align · V1 独立 fresh-eyes 用户走查（只读产品；只写走查 evidence/截图）
 *
 * 做什么：从 `user-login.html` 真实登录开始，用 Playwright 按用户视角走 U1（beta05 回访完整旅程）、
 *   U2（副本 authn 离线新建随机账号，冷启动）、U3（普通用户 vs 管理员入口）、必测提示词探针（真实模型）、
 *   U4（390 主 + 768/1280/深浅/时区）并留下逐步证据（时间/URL/点击/原始文本/pageerror/坏 4xx/截图）。
 *
 * 用法：
 *   node scripts/today-align/e2e/user-walk.cjs --phase before --base http://127.0.0.1:3831 \
 *        --authn-db D:\r3tmp\run7\before-authn.sqlite
 *   node scripts/today-align/e2e/user-walk.cjs --phase after  --base http://127.0.0.1:3832 \
 *        --authn-db D:\r3tmp\run7\after-authn.sqlite
 *   可选：--mode all|u1|u2|probes|responsive  --probes core|all|extra|none
 *        --u1-user beta05 --u1-pass Tomorrow2026  --settle-ms 2500 --chat-timeout-ms 180000
 *        --skip-extra 1  --headed 1
 *   输出：docs/handover/today-align-walk/evidence/user-walk-<phase>.json
 *        docs/handover/today-align-walk/shots/<phase>/**（截图）
 *
 * 安全护栏：仅回环地址；拒绝 3803/3804/3805 生产端口；离线 provision 只写显式传入的副本 authn*.sqlite
 *   （拒绝 C:\todaycap、拒绝仓库 data/、拒绝 view-authn*）；不落盘密码/会话 cookie；不改产品代码/数据（业务点击除外，仅副本）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) {
  console.error('缺少 playwright（在 worktree 根目录运行）：' + e.message);
  process.exit(2);
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const WALK_DIR = path.join(ROOT, 'docs', 'handover', 'today-align-walk');
const SHOT_ROOT = path.join(WALK_DIR, 'shots');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  return dflt;
}
const env = (k, d) => (process.env[k] !== undefined ? process.env[k] : d);

const PHASE = arg('phase', env('WALK_PHASE', 'before'));
const BASE = String(arg('base', env('WALK_BASE', PHASE === 'after' ? 'http://127.0.0.1:3832' : PHASE === 'r71' ? 'http://127.0.0.1:3836' : PHASE === 'r71final' ? 'http://127.0.0.1:3844' : PHASE === 'r72' ? 'http://127.0.0.1:3856' : 'http://127.0.0.1:3831'))).replace(/\/+$/, '');
const AUTHN_DB = arg('authn-db', env('WALK_AUTHN_DB', ''));
const MODE = arg('mode', env('WALK_MODE', 'all')); // all | u1 | u2 | probes | responsive
const PROBESET = arg('probes', env('WALK_PROBES', 'core')); // core | all | extra | none
const U1_USER = arg('u1-user', env('WALK_U1_USER', 'beta05'));
const U1_PASS = arg('u1-pass', env('WALK_U1_PASS', 'Tomorrow2026'));
const OUT = path.resolve(ROOT, arg('out', env('WALK_OUT', `docs/handover/today-align-walk/evidence/user-walk-${PHASE === 'r71final' ? 'r71-final' : PHASE}.json`)));
const SHOTS = path.join(SHOT_ROOT, PHASE === 'r71final' ? 'r71-final' : PHASE);
const SETTLE_MS = Number(arg('settle-ms', env('WALK_SETTLE_MS', '2600')));
const CHAT_TIMEOUT_MS = Number(arg('chat-timeout-ms', env('WALK_CHAT_TIMEOUT_MS', '180000')));
const HEADLESS = arg('headed', '0') !== '1';
const SKIP_EXTRA = arg('skip-extra', '0') === '1';
const U2_USER_ENV = arg('u2-user', env('WALK_U2_USER', ''));
const U2_PASS_ENV = arg('u2-pass', env('WALK_U2_PASS', ''));

// ── 探针清单（编排卡 §3 必测 14 条）────────────────────────────────────────────
const ALL_PROBES = [
  { id: 'today-plan', text: '今天还有什么安排？', kind: '问答/今天安排' },
  { id: 'viz-today', text: '把今天的安排做成可视化页', kind: '可视化' },
  { id: 'organize-today', text: '整理今天的安排', kind: '整理/不建任务草案' },
  { id: 'weekly-review', text: '把这周复盘一下', kind: '复盘/不建任务草案' },
  { id: 'proposal-doc', text: '生成一份提案文档', kind: '材料/提案' },
  { id: 'care-plan', text: '给带豆包去洗澡写份给家人看的照护安排', kind: '材料/照护安排' },
  { id: 'weekly-dog', text: '给带豆包去洗澡写本周周报', kind: '材料/周报' },
  { id: 'remember', text: '帮我记一件事', kind: '记一件事/plan 边界' },
  { id: 'remind-plan', text: '明天下午提醒我交方案', kind: '真任务/提醒仍应 plan' },
  { id: 'reply-message', text: '帮我回消息', kind: '帮我回消息' },
  { id: 'weekly-template', text: '帮我写一份周报模板', kind: '材料/周报模板' },
  { id: 'todo-plan', text: '给这件事列个待办计划', kind: '真任务/待办计划' },
  { id: 'viz-typo', text: '帮我做一个可视化哎。', kind: '可视化/口语' },
  { id: 'proposal-client-version', text: '把客户提案改成给客户看的版本', kind: '材料/改写' },
];
const CORE_IDS = ['today-plan', 'viz-today', 'organize-today', 'weekly-review', 'proposal-doc', 'care-plan', 'weekly-dog', 'remember', 'remind-plan', 'reply-message', 'weekly-template'];
const EXTRA_IDS = ['todo-plan', 'viz-typo', 'proposal-client-version'];
function probeList() {
  if (PROBESET === 'none') return [];
  if (PROBESET === 'all') return ALL_PROBES.slice();
  if (PROBESET === 'extra') return ALL_PROBES.filter((p) => EXTRA_IDS.includes(p.id));
  return ALL_PROBES.filter((p) => CORE_IDS.includes(p.id));
}

// ── 安全护栏 ───────────────────────────────────────────────────────────────────
function assertSafety() {
  let u;
  try { u = new URL(BASE); } catch { throw new Error('--base 不是合法 URL: ' + BASE); }
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)) throw new Error('只允许回环实例（防误触生产）：' + BASE);
  if (['3803', '3804', '3805', '80', '443'].includes(u.port || '')) throw new Error('拒绝生产端口：' + BASE);
  if (AUTHN_DB) {
    const abs = path.resolve(AUTHN_DB);
    if (!/(^|[-_.])authn[^\\/]*\.sqlite$/i.test(path.basename(abs))) throw new Error('--authn-db 必须是副本 authn*.sqlite：' + abs);
    if (/^c:\\todaycap(\\|$)/i.test(abs) || /view-authn/i.test(path.basename(abs)) || /\\data\\|\\\.data\\/i.test(abs)) throw new Error('--authn-db 指向生产/仓库数据目录，拒绝：' + abs);
    if (!fs.existsSync(abs)) throw new Error('--authn-db 不存在：' + abs);
  }
  if (!['before', 'after', 'dev', 'r71', 'r71final', 'r72'].includes(PHASE)) throw new Error('--phase 必须是 before|after|r71|r71final|r72（或 dev）');
}

// ── 证据容器 ───────────────────────────────────────────────────────────────────
const startedAt = new Date().toISOString();
const E = {
  meta: {
    script: 'scripts/today-align/e2e/user-walk.cjs', phase: PHASE, base: BASE, startedAt, node: process.version,
    mode: MODE, probeset: PROBESET, viewportPrimary: '390x844', timezone: 'Asia/Shanghai', locale: 'zh-CN',
    safety: '只读产品；仅回环副本实例；业务点击/生成只影响副本；U2 随机新账号仅离线 provision 到传入的副本 authn DB；不落盘密码/cookie；不写生产 3803。',
    authnDbUsed: AUTHN_DB ? path.basename(AUTHN_DB) : null,
  },
  steps: [],
  network: { pageErrors: [], consoleErrors: [], badResponses: [], requestFailures: [] },
  probes: [],
  u1: {}, u2: {}, u3: {}, responsive: {}, apiSnapshots: {},
  notes: [],
};

const nowIso = () => new Date().toISOString();
const rel = (abs) => path.relative(ROOT, abs).replace(/\\/g, '/');
function log(msg) { console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + msg); }
function step(id, extra) {
  const s = Object.assign({ id, at: nowIso() }, extra || {});
  E.steps.push(s);
  log('STEP ' + id + (s.note ? ' — ' + String(s.note).slice(0, 160) : ''));
  return s;
}
function note(text) { E.notes.push({ at: nowIso(), text: String(text).slice(0, 1000) }); log('NOTE ' + String(text).slice(0, 200)); }
function clip(s, n) { s = String(s === undefined || s === null ? '' : s); return s.length > n ? s.slice(0, n) + '\n…[truncated ' + (s.length - n) + ' chars]' : s; }

// ── Playwright 通用 helper ─────────────────────────────────────────────────────
function wire(page, label) {
  const curStep = () => label + ':' + (E._cur || 'init');
  page.on('pageerror', (e) => E.network.pageErrors.push({ label, step: E._cur || null, at: nowIso(), message: clip((e && e.stack) || String(e), 1200) }));
  page.on('console', (m) => { if (m.type() === 'error') E.network.consoleErrors.push({ label, step: E._cur || null, at: nowIso(), text: clip(m.text(), 500) }); });
  page.on('response', (r) => {
    if (r.status() >= 400) E.network.badResponses.push({ label, step: E._cur || null, at: nowIso(), status: r.status(), method: r.request().method(), url: r.url().replace(BASE, ''), resourceType: r.request().resourceType() });
  });
  page.on('requestfailed', (r) => {
    const f = r.failure();
    const et = f ? f.errorText : '';
    if (/ERR_ABORTED|ERR_STREAM_PREMATURE_CLOSE/i.test(et)) return;
    E.network.requestFailures.push({ label, step: E._cur || null, at: nowIso(), url: r.url().replace(BASE, ''), error: et || String(f) });
  });
}
function mark(stepId) { E._cur = stepId; }

async function shot(page, relPath, opts = {}) {
  const abs = path.join(SHOTS, relPath.endsWith('.png') ? relPath : relPath + '.png');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const o = Object.assign({ fullPage: false, animations: 'disabled', caret: 'hide', timeout: 20000 }, opts);
  try {
    await page.screenshot(Object.assign({ path: abs }, o));
  } catch (e) {
    try { await page.screenshot({ path: abs, fullPage: false, timeout: 15000 }); } catch (e2) { note('screenshot failed ' + relPath + ': ' + String(e2.message).slice(0, 160)); return null; }
  }
  return rel(abs);
}

async function t(page, sel, max) {
  try { const s = (await page.locator(sel).first().innerText({ timeout: 1500 })).trim(); return clip(s, max || 4000); } catch { return ''; }
}
async function cnt(page, sel) { try { return await page.locator(sel).count(); } catch { return 0; } }
async function bodyText(page, max) { try { return clip((await page.locator('body').innerText({ timeout: 3000 })).trim(), max || 12000); } catch { return ''; } }
async function go(page, pathname, opts = {}) {
  try { const r = await page.goto(BASE + pathname, Object.assign({ waitUntil: 'domcontentloaded', timeout: 40000 }, opts)); return r ? r.status() : 0; } catch (e) { note('goto ' + pathname + ' failed: ' + String(e.message).slice(0, 160)); return 0; }
}
async function waitFor(fn, timeout, interval) {
  const deadline = Date.now() + (timeout || 15000);
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch { /* keep */ }
    await new Promise((r) => setTimeout(r, interval || 350));
  }
  return null;
}
async function apiJson(page, pathname) {
  return await page.evaluate(async (p) => {
    try {
      const r = await fetch(p, { headers: { 'x-requested-with': 'fetch', accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
      const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch { /* not json */ }
      return { status: r.status, json: j, text: j ? undefined : String(txt).slice(0, 600) };
    } catch (e) { return { status: 0, error: String(e) }; }
  }, pathname);
}

async function loginViaUI(page, user, pass, { shotPrefix } = {}) {
  const t0 = Date.now();
  const status = await go(page, '/user-login.html');
  await page.waitForTimeout(900);
  const loginPage = { url: page.url(), status, title: await page.title().catch(() => ''), accountPlaceholder: await page.locator('#accountInput').getAttribute('placeholder').catch(() => ''), hasPwdPanel: await page.locator('#panelPwd').isVisible().catch(() => false) };
  await page.fill('#accountInput', user, { timeout: 8000 });
  await page.fill('#passwordInput', pass, { timeout: 8000 });
  if (shotPrefix) await shot(page, shotPrefix + '-filled.png');
  await page.click('#loginPwdBtn');
  let navigated = true;
  try { await page.waitForURL(/\/tomorrow\.html/, { timeout: 30000 }); } catch { navigated = false; }
  await page.waitForTimeout(1600);
  const errTexts = await page.locator('#accountError, #passwordError, #pwdHint, #loginErr').allInnerTexts().catch(() => []);
  const res = { ms: Date.now() - t0, navigated, url: page.url(), loginPage, errTexts: errTexts.map((x) => x.trim()).filter(Boolean) };
  if (!navigated) throw new Error('登录未跳转到 tomorrow.html：url=' + page.url() + ' err=' + res.errTexts.join('|'));
  return res;
}

async function onboardingVisible(page) {
  return await page.evaluate(() => {
    const o = document.querySelector('#onboarding');
    if (!o || o.hidden) return false;
    const cs = getComputedStyle(o); const r = o.getBoundingClientRect();
    return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  }).catch(() => false);
}
async function onboardingInfo(page) {
  return await page.evaluate(() => {
    const o = document.querySelector('#onboarding');
    if (!o) return { visible: false };
    const cs = getComputedStyle(o); const r0 = o.getBoundingClientRect();
    const visible = !o.hidden && cs.display !== 'none' && cs.visibility !== 'hidden' && r0.width > 0 && r0.height > 0;
    const b = document.querySelector('#obSkipAll');
    let skipRect = null, cover = null;
    if (b) {
      const r = b.getBoundingClientRect(); skipRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      cover = el ? (el.id || el.className || el.tagName) : null;
    }
    return {
      visible, stepLabel: ((document.querySelector('#obStepLabel') || {}).innerText || '').trim(),
      controls: [...o.querySelectorAll('#obControls button')].map((x) => (x.innerText || '').trim()),
      skipRect, skipCenterElement: cover,
    };
  }).catch(() => ({ visible: false }));
}
/* 引导：先「先逛逛」跳过（记录它的中心是否被通知铃铛盖住）；失败则走底部按钮（就这样→ / 都帮我盯着 / 开始使用）。
 * walkThrough=true 时故意走完整三步（U2 新用户），false 时优先跳过（U1 / 响应式）。返回前必须确认 onboarding 已隐藏。 */
async function finishOnboarding(page, { walkThrough = false } = {}) {
  const info = await onboardingInfo(page);
  if (!info.visible) return { shown: false, hidden: true };
  const out = { shown: true, initial: info, path: [], skipTopBlocked: null };
  const pickButton = async () => await page.evaluate(() => {
    const ids = ['#obPermNext', '#obWhoNext', '#obAllFocus', '#obEnter', '#obFocusNext', '#obSkipFocus', '#obWhoNext', '#obSkipWho', '#obSkipPerms', '#obSkipAll'];
    for (const s of ids) {
      const el = document.querySelector(s); if (!el) continue;
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0) return s;
    }
    return null;
  }).catch(() => null);
  const bottomWalk = async () => {
    for (let i = 0; i < 7; i++) {
      if (!(await onboardingVisible(page))) break;
      const pick = await pickButton(); if (!pick) break;
      let via = 'playwright';
      try { await page.locator(pick).click({ timeout: 2200, ...(pick === '#obSkipAll' ? { position: { x: 10, y: 16 } } : {}) }); }
      catch { via = 'js'; await page.evaluate((s) => { const el = document.querySelector(s); if (el) el.click(); }, pick).catch(() => {}); }
      out.path.push({ click: pick, via });
      await page.waitForTimeout(900);
      if (pick === '#obEnter') break;
    }
  };
  if (walkThrough) {
    await bottomWalk();
  } else {
    try { await page.locator('#obSkipAll').click({ timeout: 1800 }); out.path.push({ click: '#obSkipAll', via: 'playwright-center' }); }
    catch { out.skipTopBlocked = true; }
    await page.waitForTimeout(700);
    if (await onboardingVisible(page)) {
      try { await page.locator('#obSkipAll').click({ timeout: 1800, position: { x: 10, y: 16 } }); out.path.push({ click: '#obSkipAll', via: 'playwright-left' }); }
      catch { out.skipTopLeftFailed = true; }
      await page.waitForTimeout(700);
    }
    if (await onboardingVisible(page)) await bottomWalk();
  }
  out.hidden = !(await onboardingVisible(page));
  out.textAfter = clip(await bodyText(page, 500), 500);
  return out;
}

async function openTab(page, tab, waitMs) {
  const sel = '.tabbar [data-tab="' + tab + '"]';
  const wide = await page.evaluate(() => innerWidth >= 1024).catch(() => false);
  if (wide) {
    await page.evaluate((tb) => { const b = document.querySelector('.tabbar [data-tab="' + tb + '"]'); if (b) b.click(); }, tab).catch(() => {});
  } else try { await page.locator(sel).click({ timeout: 2200 }); } catch (e) {
    await page.evaluate((tb) => { const b = document.querySelector('.tabbar [data-tab="' + tb + '"]'); if (b) b.click(); }, tab).catch(() => {});
  }
  await page.waitForFunction((tb) => document.documentElement.getAttribute('data-tab') === tb, tab, { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.waitForTimeout(waitMs === undefined ? 1200 : waitMs);
}
async function goToday(page, waitMs) {
  await openTab(page, 'today', 800);
  /* 等批次骨架消失（若有） */
  await waitFor(async () => await page.evaluate(() => { const sk = document.querySelector('#todayBatchesSkeleton'); return !sk || sk.hidden || sk.offsetParent === null; }), 12000, 400);
  await page.waitForTimeout(waitMs === undefined ? SETTLE_MS : waitMs);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
}
async function pageState(page) {
  return await page.evaluate(() => {
    const doc = document.documentElement;
    const activePage = [...document.querySelectorAll('.page')].filter((p) => p.classList.contains('active')).map((p) => p.id)[0] || null;
    const openSubs = [...document.querySelectorAll('.subpage')].filter((s) => !s.hidden).map((s) => s.id);
    return {
      url: location.href, title: document.title, htmlTab: doc.getAttribute('data-tab'), dataTheme: doc.getAttribute('data-theme') || null,
      activePage, openSubs, scrollW: doc.scrollWidth, innerW: innerWidth, scrollH: doc.scrollHeight, innerH: innerHeight,
      overflowX: doc.scrollWidth > innerWidth + 1,
      hasDrawerOpen: !!document.querySelector('#drawerWrap:not([hidden])'),
      onboardingVisible: (() => { const o = document.querySelector('#onboarding'); if (!o || o.hidden) return false; const cs = getComputedStyle(o); const r = o.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; })(),
    };
  }).catch(() => ({}));
}
async function aboveFoldText(page, rootSel) {
  return await page.evaluate((sel) => {
    const root = document.querySelector(sel); if (!root) return '';
    const vh = innerHeight; const out = []; const seen = new Set();
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n; let count = 0;
    while ((n = tw.nextNode()) && count < 80) {
      const s = (n.textContent || '').replace(/\s+/g, ' ').trim(); if (!s) continue;
      const el = n.parentElement; if (!el || seen.has(el)) continue;
      const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
      if (r.bottom <= 2 || r.top >= vh - 2) continue;
      seen.add(el); out.push(s); count++;
    }
    return out.join(' | ').slice(0, 1800);
  }, rootSel).catch(() => '');
}

// ── Today 快照 ─────────────────────────────────────────────────────────────────
async function todaySnapshot(page) {
  const state = await pageState(page);
  const snap = {
    state,
    heroDate: await t(page, '#heroDate', 120), heroTitle: await t(page, '#page-today .hero-t', 200), heroLede: await t(page, '#heroLede', 600),
    briefText: await t(page, '#briefText', 1600),
    briefCardText: await t(page, '#briefCard', 2200),
    batchMeta: await t(page, '#todayBatchesMeta', 200), batchLabels: await page.locator('#todayBatchesList .tb-label, #todayBatchesList .tb-count').allInnerTexts().catch(() => []),
    batchSlots: await cnt(page, '#todayBatchesList .tb-slot'),
    batchText: await t(page, '#todayBatchesList', 5000),
    batchEmpty: await page.locator('#todayBatchesEmpty').isVisible().catch(() => false),
    todaySched: await t(page, '#todaySchedBody', 2000),
    live: { nowTitle: await t(page, '#lwNextTitle', 400), nowMeta: await t(page, '#lwNextMeta', 300), done: await t(page, '#lwDone', 50), memNew: await t(page, '#lwMemNew', 50), pending: await t(page, '#lwPending', 50), progressUpdated: await t(page, '#lwProgressUpdated', 200) },
    quick: await page.locator('#todayQuick button').allInnerTexts().catch(() => []),
    askHost: await t(page, '#askHost', 2500), todayCards: await t(page, '#todayCards', 3000),
    strip: await page.locator('#page-today .strip').first().innerText().catch(() => ''),
    discoveryText: await page.locator('#page-today .today-discovery').first().innerText().catch(() => ''),
    aboveFold: await aboveFoldText(page, '#page-today'),
    tckText: await t(page, '#tckToday', 2500), tckVisible: await page.locator('#tckToday').isVisible().catch(() => false),
    pageText: await t(page, '#page-today', 12000),
    dotComma: 0, dotCommaSamples: [],
  };
  snap.dotComma = ((snap.pageText || '').match(/。\s*，/g) || []).length;
  snap.dotCommaSamples = ((snap.pageText || '').match(/.{0,24}。\s*，.{0,24}/g) || []).slice(0, 5);
  return snap;
}

// ── 聊天：发送并等待回复 ────────────────────────────────────────────────────────
async function chatIdle(page, timeoutMs) {
  const ok = await waitFor(async () => await page.evaluate(() => {
    const b = document.querySelector('#sendBtn');
    if (!b) return true;
    return !(b.classList.contains('stop') || /停止/.test(b.getAttribute('aria-label') || ''));
  }), timeoutMs || 20000, 300);
  return !!ok;
}
async function chatState(page) {
  return await page.evaluate(() => {
    const body = document.querySelector('#chatBody');
    const msgs = body ? [...body.querySelectorAll('.msg')] : [];
    const last = msgs[msgs.length - 1] || null;
    const btn = document.querySelector('#sendBtn');
    return {
      total: msgs.length, assistants: msgs.filter((m) => !m.classList.contains('user')).length, users: msgs.filter((m) => m.classList.contains('user')).length,
      lastText: last ? (last.innerText || '') : '', lastClass: last ? last.className : '',
      lastButtons: last ? [...last.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean).slice(0, 12) : [],
      lastLinks: last ? [...last.querySelectorAll('a[href]')].map((a) => ({ text: (a.innerText || '').trim().slice(0, 80), href: a.getAttribute('href') })).slice(0, 10) : [],
      sendLabel: btn ? btn.getAttribute('aria-label') : null, stopping: !!(btn && (btn.classList.contains('stop') || /停止/.test(btn.getAttribute('aria-label') || ''))),
      composer: (document.querySelector('#composerInput') || {}).value || '',
    };
  }).catch(() => ({}));
}
async function sendAndWait(page, text, { via, timeoutMs = CHAT_TIMEOUT_MS, shotName } = {}) {
  await chatIdle(page, 25000);
  const before = await chatState(page);
  const t0 = Date.now();
  await page.locator('#composerInput').click({ timeout: 5000 }).catch(() => {});
  await page.locator('#composerInput').fill(text, { timeout: 8000 });
  await page.waitForTimeout(160);
  const filled = await page.locator('#composerInput').inputValue().catch(() => '');
  let clicked = true;
  try { await page.locator('#sendBtn').click({ timeout: 8000 }); } catch (e) { clicked = false; await page.evaluate(() => { const f = document.querySelector('#composer'); if (f) f.requestSubmit(); }).catch(() => {}); }
  /* 等 user 消息入列 / 流结束 / 文本稳定 */
  let sawUser = false, sawStopping = false, idleSince = 0, lastJoined = '', stable = 0, timedOut = false, lastState = null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(650);
    const s = await chatState(page);
    lastState = s;
    if (s.users > before.users) sawUser = true;
    if (s.stopping) { sawStopping = true; idleSince = 0; stable = 0; continue; }
    if (!sawUser) { if (Date.now() - t0 > 12000) break; continue; }
    const replies = await page.evaluate((n) => {
      const msgs = [...document.querySelectorAll('#chatBody .msg:not(.user)')];
      return msgs.slice(n).map((m) => ({ text: m.innerText || '', cls: m.className, buttons: [...m.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean).slice(0, 12), links: [...m.querySelectorAll('a[href]')].map((a) => ({ text: (a.innerText || '').trim().slice(0, 80), href: a.getAttribute('href') })).slice(0, 10) }));
    }, before.assistants).catch(() => []);
    const joined = replies.map((r) => r.text).join('\n');
    if (joined && joined === lastJoined) stable++; else { stable = 0; lastJoined = joined; }
    if (joined && stable >= 2 && !s.stopping) break;
    if (!joined && Date.now() - t0 > 25000) break;
    if (Date.now() >= deadline) timedOut = true;
  }
  const ms = Date.now() - t0;
  if (timedOut) { const s = await chatState(page); if (s.stopping) { try { await page.locator('#sendBtn').click({ timeout: 3000 }); } catch { /* */ } await page.waitForTimeout(1200); } }
  const after = await chatState(page);
  const replies = await page.evaluate((n) => [...document.querySelectorAll('#chatBody .msg:not(.user)')].slice(n).map((m) => ({ text: m.innerText || '', cls: m.className, buttons: [...m.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean).slice(0, 12), links: [...m.querySelectorAll('a[href]')].map((a) => ({ text: (a.innerText || '').trim().slice(0, 80), href: a.getAttribute('href') })).slice(0, 10) })), before.assistants).catch(() => []);
  const replyText = replies.map((r) => r.text).join('\n');
  let shotPath = null;
  if (shotName) shotPath = await shot(page, shotName);
  const out = {
    text, via: via || 'composer', ms, clicked, filled,
    sawUser, sawStopping, timedOut, idle: !after.stopping,
    before: { assistants: before.assistants, users: before.users }, after: { assistants: after.assistants, users: after.users },
    reply: clip(replyText, 9000), replyChars: replyText.length,
    newMessageCount: replies.length, buttons: replies.flatMap((r) => r.buttons), links: replies.flatMap((r) => r.links),
    newMessages: replies.map((r) => ({ cls: r.cls, text: clip(r.text, 3000), buttons: r.buttons, links: r.links })),
    shot: shotPath,
  };
  return out;
}

async function collectArtifacts(page, tag) {
  const r = await apiJson(page, '/api/tomorrow/artifacts?limit=50');
  const items = (r.json && Array.isArray(r.json.items)) ? r.json.items : [];
  const out = { at: nowIso(), tag, status: r.status, count: items.length, items: items.slice(0, 20).map((it) => ({ hash: it.hash, title: it.title, filename: it.filename, kind: it.kind, template: it.template, createdAt: it.createdAt, sourcesCount: it.sourcesCount, gaps: it.gaps, docVersion: it.docVersion, downloadUrl: it.downloadUrl, previewUrl: it.previewUrl, taskId: it.taskId, conversationId: it.conversationId })) };
  return out;
}

// ── 子页面/抽屉 ────────────────────────────────────────────────────────────────
async function openSubViaDrawer(page, name) {
  await openTab(page, 'chat', 500);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  let drawerVia = 'playwright';
  try { await page.locator('#drawerBtn').click({ timeout: 1800 }); } catch { drawerVia = 'js'; await page.evaluate(() => { const b = document.querySelector('#drawerBtn'); if (b) b.click(); }); }
  await page.waitForTimeout(500);
  const drawerText = await t(page, '#drawer', 3000);
  const sel = '#drawerWrap:not([hidden]) [data-dsub="' + name + '"]';
  let clicked = true;
  try { await page.locator(sel).click({ timeout: 2200 }); } catch (e) { clicked = 'js-fallback'; await page.evaluate((n) => { const b = document.querySelector('[data-dsub="' + n + '"]'); if (b) b.click(); }, name); }
  await page.waitForTimeout(900);
  return { clicked, drawerText };
}
async function captureSub(page, name, shotName) {
  const sel = '#page-' + name;
  await waitFor(async () => await page.evaluate((s) => { const el = document.querySelector(s); return el && !el.hidden; }, sel), 5000, 250);
  await page.waitForTimeout(name === 'ideas' ? 900 : 1600);
  if (name === 'ideas') {
    await waitFor(async () => await page.evaluate((s) => {
      const el = document.querySelector(s); const tx = el ? (el.innerText || '') : '';
      return tx.length > 10 && !/正在按你的记忆和任务想点子|正在读|加载中/.test(tx);
    }, sel), 26000, 800);
    await page.waitForTimeout(900);
  }
  const state = await pageState(page);
  const text = await t(page, sel, 9000);
  const shotPath = shotName ? await shot(page, shotName) : null;
  const openSubs = state.openSubs || [];
  return { name, opened: openSubs.includes('page-' + name), text, state, shot: shotPath };
}
async function closeSub(page) {
  try { await page.locator('.subpage:not([hidden]) [data-sub-back]').first().click({ timeout: 3000 }); } catch { /* */ }
  await page.waitForTimeout(500);
}

// ── U1: beta05 回访完整旅程 ─────────────────────────────────────────────────────
async function runU1(browser, { probes = probeList(), doExtras = !SKIP_EXTRA } = {}) {
  const u1 = E.u1;
  step('u1.begin', { note: 'U1 回访用户 ' + U1_USER + '，390x844，从 user-login.html 登录' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await context.newPage(); const label = 'u1'; wire(page, label);
  try {
    // 1) 登录页 → 真实登录
    mark('u1.login'); E._cur = 'u1.login';
    const loginRes = await loginViaUI(page, U1_USER, U1_PASS, { shotPrefix: 'u1/00-login' });
    u1.login = loginRes;
    step('u1.login', { note: '登录成功→' + page.url() + ' (' + loginRes.ms + 'ms)', url: page.url() });
    await page.waitForTimeout(1200);
    await shot(page, 'u1/01-landing.png');
    u1.landing = { state: await pageState(page), bodyText: await bodyText(page, 2500) };
    // 2) onboarding（fresh browser context 对 beta05 是否出现；记录并跳过）
    mark('u1.onboarding');
    if (await onboardingVisible(page)) u1.onboardingShot = await shot(page, 'u1/02-onboarding.png');
    const ob = await finishOnboarding(page, { walkThrough: false });
    u1.onboarding = ob;
    step('u1.onboarding', { note: ob.shown ? ('fresh browser context 出现首次引导；hidden=' + ob.hidden + ' path=' + JSON.stringify(ob.path) + ' 顶栏跳过被挡=' + ob.skipTopBlocked) : '未出现引导，直接进入主界面' });
    if (await onboardingVisible(page)) { // 兜底：绝不带着遮罩继续走
      await page.evaluate(() => { const b = document.querySelector('#obSkipAll'); if (b) b.click(); }).catch(() => {});
      await page.waitForTimeout(800);
      u1.onboarding.forcedHidden = !(await onboardingVisible(page));
    }
    // 3) Today 首屏
    mark('u1.today'); E._cur = 'u1.today';
    await goToday(page, 2600);
    const today = await todaySnapshot(page);
    today.shotViewport = await shot(page, 'u1/10-today-390.png');
    today.shotFull = await shot(page, 'u1/11-today-390-full.png', { fullPage: true });
    u1.today = today;
    step('u1.today', { note: '首屏: heroDate=' + today.heroDate + ' / 批次=' + JSON.stringify(today.batchLabels) + ' / slots=' + today.batchSlots + ' / 待处置=' + today.live.pending, url: page.url() });
    // 4) 起点 API 快照（同源、同样 session）
    mark('u1.api-start');
    E.apiSnapshots.u1_start = await snapshotApis(page);
    // 5) 对话页：灵感/快捷
    mark('u1.inspiration'); E._cur = 'u1.inspiration';
    await openTab(page, 'chat', 1500);
    await shot(page, 'u1/20-chat-landing.png');
    u1.inspiration = await readInspiration(page);
    step('u1.inspiration', { note: '灵感=' + JSON.stringify(u1.inspiration.prompts).slice(0, 300) });
    // 5a. 换一批（若存在）
    const refreshBtn = page.locator('#tmInsp button, #page-chat button').filter({ hasText: /换一批|换一换/ }).first();
    if (await refreshBtn.count() && await refreshBtn.isVisible().catch(() => false)) {
      const before = (u1.inspiration.prompts || []).slice();
      await refreshBtn.click().catch(() => {});
      await page.waitForTimeout(1500);
      const after = await readInspiration(page);
      u1.inspirationRefresh = { present: true, before, after: after.prompts || [], changed: JSON.stringify(before) !== JSON.stringify(after.prompts || []), raw: after };
      u1.inspiration = after;
      await shot(page, 'u1/21-inspiration-refreshed.png');
    } else { u1.inspirationRefresh = { present: false }; }
    // 5b. 点击一条灵感 → 只填输入框、不自动发
    const inspButtons = page.locator('#tmInsp [data-tmn-say], #tmInsp [data-tmn-prompt], #tmInsp [data-suggestion], #tmInsp .tmn-insp-chip');
    if (await inspButtons.count()) {
      const beforeUser = (await chatState(page)).users;
      const pickText = (u1.inspiration.prompts || []).find((x) => x && x.length <= 40 && x !== '灵感' && !/换一批|收起|展开|点一下/.test(x)) || '';
      let clickedText = '';
      const idx = await inspButtons.evaluateAll((els, want) => els.findIndex((e) => (e.getAttribute('data-tmn-say') || e.getAttribute('data-tmn-prompt') || e.getAttribute('data-suggestion') || (e.innerText || '').trim()) === want || (e.innerText || '').trim() === want), pickText).catch(() => -1);
      const target = idx >= 0 ? inspButtons.nth(idx) : inspButtons.first();
      clickedText = (await target.getAttribute('data-tmn-say').catch(() => null)) || (await target.innerText().catch(() => '')).trim();
      await target.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(900);
      const cs = await chatState(page);
      u1.inspirationPick = { pickText: clickedText, composerAfter: cs.composer, autoSent: cs.users > beforeUser, userCountBefore: beforeUser, userCountAfter: cs.users };
      await shot(page, 'u1/22-inspiration-picked.png');
      await page.locator('#composerInput').fill('').catch(() => {});
    }
    // 5c. 收起/展开
    if (await page.locator('#tmInspToggle').count()) {
      try {
        const exp0 = await page.locator('#tmInspToggle').getAttribute('aria-expanded');
        await page.locator('#tmInspToggle').click({ timeout: 4000 });
        await page.waitForTimeout(500);
        const exp1 = await page.locator('#tmInspToggle').getAttribute('aria-expanded');
        const panelHidden = await page.locator('#tmInspPanel').evaluate((el) => el.hidden).catch(() => null);
        await page.locator('#tmInspToggle').click({ timeout: 4000 }); await page.waitForTimeout(400);
        const exp2 = await page.locator('#tmInspToggle').getAttribute('aria-expanded');
        u1.inspirationToggle = { exp0, exp1, panelHidden, exp2 };
      } catch (e) { u1.inspirationToggle = { error: String(e.message).slice(0, 160) }; }
    }
    // 6) Today 快捷点击行为（填输入框不自动发）
    mark('u1.quick'); E._cur = 'u1.quick';
    await goToday(page, 1500);
    let quickBtn = page.locator('#todayQuick button').filter({ hasText: '今天还有什么安排' }).first();
    if (!(await quickBtn.count())) quickBtn = page.locator('#todayQuick button').first(); // after：动态快捷（data-tmn-quick-text）
    if (await quickBtn.count() && await quickBtn.isVisible().catch(() => false)) {
      const beforeUsers = (await chatState(page)).users;
      const tabBefore = (await pageState(page)).htmlTab;
      await quickBtn.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(900);
      const cs = await chatState(page); const st = await pageState(page);
      const quickTxt = (await quickBtn.getAttribute('data-tmn-quick-text').catch(() => null)) || (await quickBtn.innerText().catch(() => '')).trim();
      u1.quickClick = { present: true, text: quickTxt, tabBefore, tabAfter: st.htmlTab, composerAfter: cs.composer, autoSent: cs.users > beforeUsers, usersBefore: beforeUsers, usersAfter: cs.users, shot: await shot(page, 'u1/23-today-quick-click.png') };
      await page.locator('#composerInput').fill('').catch(() => {});
    } else { u1.quickClick = { present: false }; }
    step('u1.quick', { note: JSON.stringify(u1.quickClick).slice(0, 240) });

    // 7) 必测提示词探针（UI 真发）
    mark('u1.probes');
    const probeResults = [];
    if (probes && probes.length) {
      await openTab(page, 'chat', 1000);
      for (const p of probes) {
        E._cur = 'u1.probe.' + p.id;
        log('probe → ' + p.id + ': ' + p.text);
        let r;
        try { r = await sendAndWait(page, p.text, { via: 'composer', shotName: 'u1/probe-' + p.id + '.png' }); } catch (e) { r = { text: p.text, error: String(e.message).slice(0, 400) }; }
        const rec = Object.assign({ id: p.id, kind: p.kind, at: nowIso() }, r);
        probeResults.push(rec); E.probes.push(rec);
        log('probe ← ' + p.id + ' ' + (rec.ms ? rec.ms + 'ms' : 'ERR') + ' reply(' + (rec.replyChars || 0) + '): ' + String(rec.reply || rec.error || '').replace(/\s+/g, ' ').slice(0, 150));
        await page.waitForTimeout(300);
      }
    }
    u1.probes = probeResults;
    E.apiSnapshots.u1_after_probes = await snapshotApis(page);
    u1.artifactsAfterProbes = await collectArtifacts(page, 'u1_after_probes');
    step('u1.probes.done', { note: probeResults.length + ' 条；artifact=' + u1.artifactsAfterProbes.count });
    await shot(page, 'u1/30-chat-after-probes.png');

    // 8) 任务页：列表/看板/详情/材料
    mark('u1.tasks'); E._cur = 'u1.tasks';
    await openTab(page, 'tasks', 1800);
    await waitFor(async () => (await cnt(page, '#taskList .task-card, #taskList .empty-note')) > 0, 10000, 400);
    await page.waitForTimeout(1000);
    u1.tasks = await captureTasks(page);
    await shot(page, 'u1/40-tasks-390.png');
    await shot(page, 'u1/41-tasks-390-full.png', { fullPage: true });
    step('u1.tasks', { note: 'task cards=' + u1.tasks.cards.length + ' groups=' + JSON.stringify(u1.tasks.groups) });
    // 8a. 看板
    try {
      await page.locator('[data-task-view="board"]').click({ timeout: 4000 }); await page.waitForTimeout(1800);
      u1.tasks.board = { text: await t(page, '#taskBoardView', 5000), shot: await shot(page, 'u1/42-tasks-board.png') };
      await page.locator('[data-task-view="list"]').click({ timeout: 4000 }); await page.waitForTimeout(1000);
    } catch (e) { u1.tasks.board = { error: String(e.message).slice(0, 200) }; }
    // 8b. 打开「带豆包」任务详情 + 材料区
    const target = u1.tasks.cards.find((c) => /带豆包|洗澡|照护/.test(c.text)) || u1.tasks.cards[0];
    if (target) {
      E._cur = 'u1.taskDetail';
      try {
        await page.locator('#taskList .task-card[data-task-id="' + target.id + '"]').click({ timeout: 5000 });
        await page.waitForTimeout(2200);
        u1.taskDetail = await captureTaskDetail(page, target);
        step('u1.taskDetail', { note: 'open: ' + target.title + ' | materials=' + (u1.taskDetail.materialsText || '').replace(/\s+/g, ' ').slice(0, 160) });
      } catch (e) { u1.taskDetail = { error: String(e.message).slice(0, 300), target }; }
    }
    await closeTaskDetail(page);

    // 9) 记忆页
    mark('u1.memory'); E._cur = 'u1.memory';
    await openTab(page, 'memory', 1200);
    await waitFor(async () => await page.evaluate(() => { const s = document.querySelector('#summaryBox'); return s && s.getAttribute('aria-busy') !== 'true'; }), 14000, 500);
    await page.waitForTimeout(1500);
    u1.memory = await captureMemory(page);
    await shot(page, 'u1/50-memory-390.png');
    await shot(page, 'u1/51-memory-390-full.png', { fullPage: true });
    step('u1.memory', { note: '画像字符=' + (u1.memory.profileText || '').length + ' factsText=' + (u1.memory.factsText || '').length + ' 敏感命中=' + JSON.stringify(u1.memory.sensitiveHits) });
    // 10) 照见 等子页（从抽屉进入，用户路径）
    mark('u1.subpages'); E._cur = 'u1.subpages';
    u1.subpages = {};
    for (const name of ['insight', 'ideas', 'activity', 'relations', 'system', 'search', 'library', 'guardian']) {
      try {
        const nav = await openSubViaDrawer(page, name);
        const cap = await captureSub(page, name, 'u1/sub-' + name + '.png');
        u1.subpages[name] = Object.assign({ drawerOpened: nav.clicked, drawerText: clip(nav.drawerText || '', 800) }, cap);
        step('u1.sub.' + name, { note: 'opened=' + cap.opened + ' chars=' + (cap.text || '').length });
        await openTab(page, 'chat', 700);
      } catch (e) { u1.subpages[name] = { error: String(e.message).slice(0, 300) }; }
    }
    // 11) 我的（复盘数字/数据源/清理入口）
    mark('u1.mine'); E._cur = 'u1.mine';
    await openTab(page, 'mine', 2000);
    await page.waitForTimeout(1500);
    u1.mine = await captureMine(page);
    await shot(page, 'u1/60-mine-390.png');
    await shot(page, 'u1/61-mine-390-full.png', { fullPage: true });
    step('u1.mine', { note: 'mine chars=' + (u1.mine.text || '').length });
    // 11a. 通知中心
    try {
      await page.locator('#notifyCard button').filter({ hasText: /通知中心|到点提醒/ }).first().click({ timeout: 4000 });
      await page.waitForTimeout(1500);
      u1.notifications = { text: await t(page, '.ntf-sheet', 3000), shot: await shot(page, 'u1/62-notifications.png') };
      const closeBtn = page.locator('.ntf-close').first(); if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(500);
    } catch (e) { u1.notifications = { error: String(e.message).slice(0, 200) }; }
    // 11b. 数据源页 / 健康演示页（通过我的页入口 → 新页面；记录 URL 与文本）
    try {
      E._cur = 'u1.collectSources';
      const r = await page.goto(BASE + '/collect-sources.html', { waitUntil: 'domcontentloaded', timeout: 40000 });
      await page.waitForTimeout(2600);
      u1.collectSources = { status: r ? r.status() : 0, url: page.url(), title: await page.title().catch(() => ''), text: clip(await bodyText(page, 5000), 5000), shot: await shot(page, 'u1/70-collect-sources.png') };
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await page.waitForTimeout(2000);
      E._cur = 'u1.healthMock';
      const r2 = await page.goto(BASE + '/health-mock.html', { waitUntil: 'domcontentloaded', timeout: 40000 });
      await page.waitForTimeout(2200);
      u1.healthMock = { status: r2 ? r2.status() : 0, url: page.url(), title: await page.title().catch(() => ''), text: clip(await bodyText(page, 2500), 2500), shot: await shot(page, 'u1/71-health-mock.png') };
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await page.waitForTimeout(2500);
    } catch (e) { u1.dataSourcePagesError = String(e.message).slice(0, 300); }
    // 12) 管理员面（beta05 是 admin）：/admin /admin/params /manage.html
    mark('u1.admin'); E._cur = 'u1.admin';
    u1.admin = await captureAdmin(context, page, 'u1');
    // 13) 登出 → 回登录页
    mark('u1.logout'); E._cur = 'u1.logout';
    try {
      await go(page, '/tomorrow.html', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2600);
      await openTab(page, 'mine', 1500);
      await page.locator('#logoutRow').click({ timeout: 5000 });
      await page.waitForURL(/user-login\.html/, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(800);
      u1.logout = { urlAfter: page.url(), ok: /user-login\.html/.test(page.url()), shot: await shot(page, 'u1/90-after-logout.png') };
      step('u1.logout', { note: u1.logout.urlAfter });
      // 登出后访问受保护页应回登录
      const g = await page.goto(BASE + '/tomorrow.html', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
      await page.waitForTimeout(800);
      u1.guardAfterLogout = { landedUrl: page.url(), status: g ? g.status() : 0 };
    } catch (e) { u1.logout = { error: String(e.message).slice(0, 300) }; }
    // 14) 响应式/深浅/时区（复用 u1 context 已登出→另开 context 登录）
    if (doExtras) {
      E.u1.responsive = await runResponsive(browser, { timezone: 'Asia/Shanghai', user: U1_USER, pass: U1_PASS });
    }
  } catch (e) {
    u1.fatal = String((e && e.stack) || e).slice(0, 1500);
    note('U1 fatal: ' + String(e.message).slice(0, 300));
    try { u1.fatalShot = await shot(page, 'u1/99-fatal.png'); } catch { /* */ }
  } finally {
    await context.close().catch(() => {});
  }
  return u1;
}

async function snapshotApis(page) {
  const urls = ['/api/tomorrow/tasks?limit=100', '/api/tomorrow/brief', '/api/tomorrow/briefs', '/api/tomorrow/review', '/api/tomorrow/insights', '/api/tomorrow/insight-board', '/api/tomorrow/memory?scope=global', '/api/tomorrow/memory/summary', '/api/tomorrow/artifacts?limit=50', '/api/tomorrow/extract', '/api/tomorrow/relations', '/api/tomorrow/feed?limit=5', '/api/tomorrow/feed/batches?limit=5', '/api/tomorrow/notifications?limit=50'];
  const out = {};
  for (const u of urls) {
    const r = await apiJson(page, u);
    let sum = null;
    if (r.json && typeof r.json === 'object') {
      const j = r.json;
      sum = { keys: Object.keys(j).slice(0, 14) };
      if (Array.isArray(j.items)) sum.items = j.items.length;
      if (Array.isArray(j.tasks)) sum.tasks = j.tasks.length;
      if (Array.isArray(j.people)) sum.people = j.people.length;
    }
    out[u] = { status: r.status, summary: sum, json: r.json === undefined ? null : r.json, text: r.text };
  }
  return out;
}

async function readInspiration(page) {
  return await page.evaluate(() => {
    const bar = document.querySelector('#tmInsp');
    const promptSet = new Set();
    const items = [];
    const collect = (b) => {
      const say = (b.getAttribute('data-tmn-say') || b.getAttribute('data-tmn-prompt') || b.getAttribute('data-suggestion') || '').trim();
      const why = ((b.querySelector('.tmn-insp-why') || {}).innerText || '').replace(/\s+/g, ' ').trim();
      const kind = b.getAttribute('data-tmn-kind') || '';
      const text = (b.innerText || '').replace(/\s+/g, ' ').trim();
      const x = say || text;
      if (x && x.length < 120 && !promptSet.has(x)) { promptSet.add(x); items.push({ say: x, why, kind, text: text.slice(0, 160) }); }
    };
    document.querySelectorAll('#tmInsp [data-tmn-say], #tmInsp [data-tmn-prompt], #tmInsp [data-suggestion], #tmInsp .tmn-insp-chip, #tmInsp [data-insp-id], #tmInsp [data-sug-id]').forEach(collect);
    if (!promptSet.size) document.querySelectorAll('#tmInsp .tmn-insp-panel button, #tmInsp [role="group"] button').forEach(collect);
    const srcLine = ((document.querySelector('#tmInspSrcLine') || {}).innerText || '').trim();
    const extraSelectors = ['#page-chat [data-suggestion]', '#page-chat [data-sug]', '#page-chat .suggestion-chip', '#page-chat [data-insp-id]', '#page-chat [data-starter]'];
    const extras = []; extraSelectors.forEach((s) => document.querySelectorAll(s).forEach((b) => { const x = (b.innerText || '').replace(/\s+/g, ' ').trim(); if (x) extras.push(x); }));
    const refresh = [...document.querySelectorAll('#tmInsp button, #page-chat button')].filter((b) => b.offsetParent !== null && /换一批|换一换/.test(b.innerText || '')).map((b) => (b.innerText || '').trim())[0] || null;
    return {
      present: !!bar, text: bar ? (bar.innerText || '').replace(/\n+/g, ' | ').slice(0, 1500) : '',
      prompts: [...promptSet], items, sourceLine: srcLine, extras: [...new Set(extras)], refreshButton: refresh,
      chips: [...document.querySelectorAll('#chatBody [data-chip]')].map((b) => (b.innerText || '').trim()),
      allInspHtmlAttrs: bar ? [...bar.querySelectorAll('button')].map((b) => ({ t: (b.innerText || '').trim().slice(0, 50), attrs: [...b.attributes].map((a) => a.name + '=' + a.value).filter((x) => !/^class=|^id=|^type=/.test(x)).slice(0, 4) })).slice(0, 14) : [],
    };
  }).catch(() => ({}));
}

async function captureTasks(page) {
  return await page.evaluate(() => {
    const list = document.querySelector('#taskList');
    const cards = [...document.querySelectorAll('#taskList .task-card')].map((c) => ({
      id: c.getAttribute('data-task-id') || '', title: ((c.querySelector('.title') || {}).innerText || '').trim(),
      text: (c.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 420),
    }));
    const groups = [...document.querySelectorAll('#taskList .task-group')].map((g) => ({ title: ((g.querySelector('.task-group-title') || {}).innerText || '').trim(), n: g.querySelectorAll('.task-card').length }));
    const listText = list ? (list.innerText || '').slice(0, 9000) : '';
    return { cards, groups, listText, empty: !!document.querySelector('#taskList .empty-note'), emptyText: ((document.querySelector('#taskList .empty-note') || {}).innerText || '') };
  }).catch(() => ({ cards: [], groups: [], listText: '' }));
}

async function captureTaskDetail(page, target) {
  const text = await t(page, '#detailBody', 9000);
  const buttons = await page.locator('#detailBody button').allInnerTexts().catch(() => []);
  const matTemplates = await page.locator('#taskMaterials [data-mat-template]').allInnerTexts().catch(() => []);
  const matAll = await page.locator('#taskMaterials').count() ? await t(page, '#taskMaterials', 4000) : '';
  const out = {
    taskId: target.id, taskTitle: target.title,
    detailText: text, buttons: buttons.map((x) => x.trim()).filter(Boolean).slice(0, 30),
    materialsText: matAll, matTemplates: matTemplates.map((x) => x.trim()).filter(Boolean),
    hasGenerateAppropriate: /生成合适材料/.test(await bodyText(page, 40000)),
    shot: await shot(page, 'u1/43-task-detail.png'),
    shotFull: await shot(page, 'u1/44-task-detail-full.png', { fullPage: true }),
    state: await pageState(page),
  };
  // 若有「生成合适材料」/推荐/固定模板按钮，只看不点（探针材料由对话生成）；记录推荐/固定按钮
  out.matButtons = await page.evaluate(() => [...document.querySelectorAll('#taskMaterials button')].map((b) => (b.innerText || '').trim()).filter(Boolean).slice(0, 20));
  out.genButtons = await page.evaluate(() => [...document.querySelectorAll('#detailBody button')].map((b) => (b.innerText || '').trim()).filter((x) => /生成合适材料|生成材料|推荐/.test(x)).slice(0, 10));
  // after 目标：主按钮「生成合适材料」→ 点一下看反馈/是否出现选项/结果（before 无此按钮则跳过）
  try {
    const gen = page.locator('#detailBody button').filter({ hasText: /生成合适材料/ }).first();
    if (await gen.count() && await gen.isVisible().catch(() => false)) {
      const beforeMat = await t(page, '#taskMatList', 8000);
      await gen.click({ timeout: 5000 }).catch(() => {});
      const g0 = Date.now();
      await page.waitForTimeout(1500);
      let genDone = false;
      for (let i = 0; i < 45; i++) {
        const st = await page.evaluate(() => { const d = document.querySelector('#detailBody'); const tx = d ? (d.innerText || '') : ''; const m = document.querySelector('#taskMatList'); return { generating: /正在让 AI|正在生成/.test(tx), mat: m ? (m.innerText || '') : '' }; }).catch(() => ({}));
        if (!st.generating && st.mat && st.mat !== beforeMat && i >= 2) { genDone = true; break; }
        if (!st.generating && i >= 8) { genDone = true; break; }
        await page.waitForTimeout(800);
      }
      out.generateClick = {
        clicked: true, waitMs: Date.now() - g0, genDone, beforeMat, afterMat: await t(page, '#taskMatList', 8000),
        taskMatScroll: await t(page, '#taskMaterials', 4000),
        detailTail: clip((await t(page, '#detailBody', 12000)).slice(-3000), 3000),
        bodyTail: clip((await bodyText(page, 20000)).slice(-3000), 3000),
        shot: await shot(page, 'u1/45-task-detail-generate.png'),
      };
      // 若有弹层，记录并按 Esc 关闭；再试「生成/就按推荐」按钮（最多一次）
      const confirm = page.locator('[role="dialog"] button, .sheet button, .modal button').filter({ hasText: /生成|就按|开始|推荐/ }).first();
      if (await confirm.count() && await confirm.isVisible().catch(() => false)) {
        out.generateClick.confirmText = (await confirm.innerText().catch(() => '')).trim();
        await confirm.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(6000);
        out.generateClick.afterConfirm = { mat: await t(page, '#taskMaterials', 4000), tail: clip((await t(page, '#detailBody', 12000)).slice(-2500), 2500), shot: await shot(page, 'u1/46-task-detail-generated.png') };
      }
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(600);
    }
  } catch (e) { out.generateClickError = String(e.message).slice(0, 200); }
  return out;
}
async function closeTaskDetail(page) {
  try {
    if (await page.locator('#detailBack').isVisible().catch(() => false)) { await page.locator('#detailBack').click({ timeout: 3000 }); await page.waitForTimeout(900); }
  } catch { /* */ }
}

const SENSITIVE_RE = [/GA26/g, /验收/g, /我替你办成了/g, /生成了文件/g, /开发者/g, /PPT\s*11\s*页/gi, /PPT11页/gi, /把凌晨睡觉任务排最前/g, /买牛奶/g, /交季度报告/g, /GR2/g, /一分钟后提醒/g];

async function captureMemory(page) {
  const state = await pageState(page);
  const profile = await t(page, '#summaryBox', 5000);
  const topics = await t(page, '#v4MemTopics', 5000);
  const factsText = await t(page, '#memFactsCard', 12000);
  const countText = await t(page, '#memGridCount', 200);
  const factItems = await page.evaluate(() => [...document.querySelectorAll('#factList .mem-item')].map((c) => ({ id: c.getAttribute('data-fact-id') || '', text: (c.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500) })));
  const full = await t(page, '#page-memory', 16000);
  const sensitiveHits = [];
  for (const re of SENSITIVE_RE) { const m = full.match(re); if (m) sensitiveHits.push(m[0]); }
  const entries = await page.evaluate(() => [...document.querySelectorAll('#page-memory button, #page-memory a')].map((b) => (b.innerText || '').trim()).filter((x) => x && x.length < 30 && /清理|重建|归档|校准|整理|删除|纠正/.test(x)).slice(0, 20));
  return { state, profileText: profile, topicsText: topics, countText, factCount: factItems.length, factItems: factItems.slice(0, 60), factsText: clip(factsText, 12000), fullText: full, sensitiveHits, cleanupEntries: [...new Set(entries)] };
}

async function captureMine(page) {
  return await page.evaluate(() => {
    const el = document.querySelector('#page-mine');
    const text = el ? (el.innerText || '').slice(0, 16000) : '';
    const rows = el ? [...el.querySelectorAll('.mine-row')].map((b) => (b.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 220)) : [];
    const cards = el ? [...el.querySelectorAll('.card')].slice(0, 24).map((c) => (c.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 700)) : [];
    const suspicious = [];
    [['GA26', /GA26/], ['验收', /验收/], ['我替你办成了', /我替你办成了/], ['开发者', /开发者/], ['active', /\bactive\b/i]].forEach(([k, re]) => { if (re.test(text)) suspicious.push(k); });
    return { text, rows, cards, suspicious, reviewCard: (el ? [...el.querySelectorAll('.card')].filter((c) => /复盘|本周/.test(c.innerText || '')).map((c) => (c.innerText || '').trim().slice(0, 1000)) : []) };
  }).catch(() => ({}));
}

async function captureAdmin(context, page, tag) {
  const out = {};
  const req = context.request;
  for (const p of ['/admin', '/admin/params', '/admin/audit', '/manage.html']) {
    try {
      const r = await req.get(BASE + p, { maxRedirects: 0, failOnStatusCode: false, timeout: 30000 });
      const body = await r.text().catch(() => '');
      out[p] = { status: r.status(), location: r.headers()['location'] || null, contentType: (r.headers()['content-type'] || '').split(';')[0], bytes: body.length, title: (/<title>([^<]*)<\/title>/i.exec(body) || [])[1] || null, text: clip(body.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), 600) };
    } catch (e) { out[p] = { error: String(e.message).slice(0, 200) }; }
  }
  // 截管理端页面（admin 用户）
  try {
    E._cur = 'u3.admin'; mark('u3.admin');
    const r = await page.goto(BASE + '/admin', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(2500);
    out.adminPage = { status: r ? r.status() : 0, url: page.url(), title: await page.title().catch(() => ''), text: clip(await bodyText(page, 5000), 5000), shot: await shot(page, 'u3/admin-390.png'), state: await pageState(page) };
    step('u3.admin', { note: '/admin status=' + out['/admin'].status + ' page=' + out.adminPage.status + ' url=' + out.adminPage.url });
  } catch (e) { out.adminPageError = String(e.message).slice(0, 300); }
  return out;
}

// ── U2: 全新用户冷启动 ─────────────────────────────────────────────────────────
async function provisionU2() {
  if (U2_USER_ENV && U2_PASS_ENV) return { username: U2_USER_ENV, password: U2_PASS_ENV, reusedEnv: true, provisioned: 'env' };
  if (!AUTHN_DB) throw new Error('U2 需要 --authn-db 指向副本 authn*.sqlite（离线建随机新号）；拒绝使用生产 authn。');
  const runId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(4, 14) + '-' + randomBytes(2).toString('hex');
  const username = 'walku2-' + runId;
  const password = 'Walk-' + randomBytes(18).toString('base64url');
  const mod = await import(pathToFileURL(path.join(ROOT, 'server/tomorrow/authn/index.js')).href);
  const envObj = Object.assign({}, process.env, { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.resolve(AUTHN_DB) });
  let r; let err = null;
  for (let i = 0; i < 3; i++) {
    try { r = await mod.provisionAccount({ username, password }, { env: envObj }); break; } catch (e) { err = String(e.message).slice(0, 300); await new Promise((res) => setTimeout(res, 700)); }
  }
  if (!r) throw new Error('provisionAccount 失败: ' + err);
  if (!r.ok && r.code !== 'authn.account_exists') throw new Error('provisionAccount 返回失败: ' + JSON.stringify(r).slice(0, 300));
  return { username, password, ownerId: r.ownerId || null, provisioned: r.ok === true, provisionCode: r.code || null, authnDb: path.basename(AUTHN_DB) };
}

const U2_MARKERS = ['带豆包', '买牛奶', 'GA26', '验收', '我替你办成了', '开发者', '产品评审', '王总', '交季度报告', '客户提案', 'PPT 11 页', '照护清单', '把今天的安排做成可视化页', '整理今天的安排', '把这周复盘一下', '生成一份提案文档', '给这件事列个待办计划'];

async function runU2(browser) {
  const u2 = E.u2;
  step('u2.begin', { note: 'U2 全新用户（离线在副本 authn DB provision 随机新号）' });
  let prov;
  try { prov = await provisionU2(); } catch (e) { u2.fatal = 'provision: ' + String(e.message).slice(0, 400); note(u2.fatal); return u2; }
  u2.account = { username: prov.username, ownerId: prov.ownerId || null, provisioned: prov.provisioned, provisionCode: prov.provisionCode, authnDb: prov.authnDb || null, password: '<redacted>' };
  step('u2.provision', { note: '新号 ' + prov.username + ' owner=' + (prov.ownerId || '?') + ' db=' + (prov.authnDb || '?') });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await context.newPage(); wire(page, 'u2');
  try {
    // 登录页 → 新账号登录
    mark('u2.login'); E._cur = 'u2.login';
    u2.login = await loginViaUI(page, prov.username, prov.password, { shotPrefix: 'u2/00-login' });
    step('u2.login', { note: '新号登录→' + page.url() + ' (' + u2.login.ms + 'ms)' });
    await page.waitForTimeout(1500);
    await shot(page, 'u2/01-landing.png');
    u2.landing = { state: await pageState(page), bodyText: await bodyText(page, 3500) };
    // 首次引导
    mark('u2.onboarding');
    if (await onboardingVisible(page)) await shot(page, 'u2/02-onboarding.png');
    const ob = await finishOnboarding(page, { walkThrough: true });
    u2.onboarding = ob;
    if (await onboardingVisible(page)) {
      await page.evaluate(() => { const b = document.querySelector('#obSkipAll'); if (b) b.click(); }).catch(() => {});
      await page.waitForTimeout(800);
      u2.onboarding.forcedHidden = !(await onboardingVisible(page));
    }
    step('u2.onboarding', { note: 'onboarding shown=' + ob.shown + ' hidden=' + ob.hidden + ' path=' + JSON.stringify(ob.path || []) });
    // Today 空态
    mark('u2.today.empty'); E._cur = 'u2.today.empty';
    await goToday(page, 2800);
    u2.todayEmpty = await todaySnapshot(page);
    u2.todayEmpty.markersFound = U2_MARKERS.filter((m) => (u2.todayEmpty.pageText || '').includes(m));
    u2.todayEmpty.shot = await shot(page, 'u2/10-today-empty-390.png');
    u2.todayEmpty.shotFull = await shot(page, 'u2/11-today-empty-390-full.png', { fullPage: true });
    step('u2.today.empty', { note: 'hero=' + u2.todayEmpty.heroDate + ' 批次=' + JSON.stringify(u2.todayEmpty.batchLabels) + ' empty=' + u2.todayEmpty.batchEmpty + ' 他人标记=' + JSON.stringify(u2.todayEmpty.markersFound) });
    // 灵感/快捷是否空账号也推“有数据”的句子
    mark('u2.inspiration'); E._cur = 'u2.inspiration';
    await openTab(page, 'chat', 1400);
    u2.inspiration = await readInspiration(page);
    u2.inspiration.emptyAccountUnsupported = (u2.inspiration.prompts || []).filter((x) => /今天的安排|这周复盘|可视化页|提案|周报|照护/.test(x));
    u2.inspiration.shot = await shot(page, 'u2/20-chat-empty.png');
    step('u2.inspiration', { note: 'prompts=' + JSON.stringify(u2.inspiration.prompts).slice(0, 300) });
    // U2 冷启动对话（真发）
    mark('u2.chat'); E._cur = 'u2.chat';
    u2.turns = [];
    const u2prompts = [
      { id: 'remember-empty', text: '帮我记一件事' },
      { id: 'remember-task', text: '帮我记一件事：明天下午三点给妈妈打电话' },
      { id: 'like-statement', text: '我喜欢喝热美式，不加糖' },
      { id: 'proposal-little-data', text: '生成一份提案文档' },
    ];
    for (const p of u2prompts) {
      E._cur = 'u2.turn.' + p.id; log('u2 turn → ' + p.id + ': ' + p.text);
      let r;
      try { r = await sendAndWait(page, p.text, { via: 'composer', timeoutMs: CHAT_TIMEOUT_MS, shotName: 'u2/turn-' + p.id + '.png' }); } catch (e) { r = { text: p.text, error: String(e.message).slice(0, 400) }; }
      const rec = Object.assign({ id: p.id, at: nowIso() }, r); u2.turns.push(rec); E.probes.push(Object.assign({ phase: 'u2' }, rec));
      log('u2 turn ← ' + p.id + ' ' + (rec.ms || 'ERR') + 'ms reply(' + (rec.replyChars || 0) + '): ' + String(rec.reply || rec.error || '').replace(/\s+/g, ' ').slice(0, 150));
      await page.waitForTimeout(500);
    }
    step('u2.chat.done', { note: u2.turns.length + ' turns' });
    // 等记忆/任务抽取落库
    await page.waitForTimeout(3500);
    E.apiSnapshots.u2_after_chat = await snapshotApis(page);
    u2.artifactsAfterChat = await collectArtifacts(page, 'u2_after_chat');
    u2.tasksApi = await apiJson(page, '/api/tomorrow/tasks?limit=100');
    u2.memoryApi = await apiJson(page, '/api/tomorrow/memory?scope=global');
    u2.memItems = (u2.memoryApi.json && u2.memoryApi.json.items) || [];
    const taskItems = (u2.tasksApi.json && u2.tasksApi.json.items) || [];
    u2.taskItems = taskItems.map((x) => ({ id: x.id, name: x.name || x.title, status: x.status, dueAt: x.dueAt }));
    step('u2.api', { note: 'tasks=' + u2.taskItems.length + ' facts=' + u2.memItems.length + ' artifacts=' + (u2.artifactsAfterChat.count || 0) });

    // 刷新 Today 看是否真实更新
    mark('u2.today.after'); E._cur = 'u2.today.after';
    await goToday(page, 3000);
    u2.todayAfter = await todaySnapshot(page);
    u2.todayAfter.markersFound = U2_MARKERS.filter((m) => (u2.todayAfter.pageText || '').includes(m));
    u2.todayAfter.shot = await shot(page, 'u2/30-today-after-390.png');
    u2.todayAfter.shotFull = await shot(page, 'u2/31-today-after-390-full.png', { fullPage: true });
    step('u2.today.after', { note: '批次=' + JSON.stringify(u2.todayAfter.batchLabels) + ' slots=' + u2.todayAfter.batchSlots + ' 他人标记=' + JSON.stringify(u2.todayAfter.markersFound) });
    // 任务页
    E._cur = 'u2.tasks';
    await openTab(page, 'tasks', 1800);
    await waitFor(async () => (await cnt(page, '#taskList .task-card, #taskList .empty-note')) > 0, 10000, 400);
    await page.waitForTimeout(900);
    u2.tasks = await captureTasks(page);
    u2.tasks.shot = await shot(page, 'u2/40-tasks-390.png');
    step('u2.tasks', { note: 'cards=' + u2.tasks.cards.length });
    // 记忆页
    E._cur = 'u2.memory';
    await openTab(page, 'memory', 1200);
    await waitFor(async () => await page.evaluate(() => { const s = document.querySelector('#summaryBox'); return s && s.getAttribute('aria-busy') !== 'true'; }), 14000, 500);
    await page.waitForTimeout(1400);
    u2.memory = await captureMemory(page);
    u2.memory.shot = await shot(page, 'u2/50-memory-390.png');
    u2.memory.markersFound = U2_MARKERS.filter((m) => (u2.memory.fullText || '').includes(m));
    step('u2.memory', { note: 'facts=' + u2.memory.factCount + ' profileChars=' + (u2.memory.profileText || '').length + ' hotspots=' + JSON.stringify(u2.memory.markersFound) });
    // 照见 / 点子 / 复盘（空时应诚实）
    E._cur = 'u2.subpages';
    u2.subpages = {};
    for (const name of ['insight', 'ideas']) {
      try {
        const nav = await openSubViaDrawer(page, name);
        const cap = await captureSub(page, name, 'u2/sub-' + name + '.png');
        u2.subpages[name] = Object.assign({ drawerOpened: nav.clicked }, cap);
        await openTab(page, 'chat', 600);
      } catch (e) { u2.subpages[name] = { error: String(e.message).slice(0, 200) }; }
    }
    await openTab(page, 'mine', 2200);
    await page.waitForTimeout(1500);
    u2.mine = await captureMine(page);
    u2.mine.shot = await shot(page, 'u2/60-mine-390.png');
    u2.mine.shotFull = await shot(page, 'u2/61-mine-390-full.png', { fullPage: true });
    step('u2.mine', { note: 'review=' + JSON.stringify(u2.mine.reviewCard || []).slice(0, 200) });
    // 隔离快速检查：拿 U1 的 task id 试试
    E._cur = 'u2.isolation';
    const u1Task = (E.u1.tasks && E.u1.tasks.cards && E.u1.tasks.cards[0]) ? E.u1.tasks.cards[0] : null;
    u2.isolation = { otherTaskId: u1Task ? u1Task.id : null };
    if (u1Task) {
      u2.isolation.getOtherTask = await apiJson(page, '/api/tomorrow/tasks/' + encodeURIComponent(u1Task.id));
      u2.isolation.getOtherTaskSnippet = clip(JSON.stringify(u2.isolation.getOtherTask.json || u2.isolation.getOtherTask.text || '').slice(0, 400), 400);
      delete u2.isolation.getOtherTask.json; delete u2.isolation.getOtherTask.text;
    }
    const exp = await apiJson(page, '/api/tomorrow/export'); u2.isolation.exportStatus = exp.status; u2.isolation.exportHasOtherMarkers = U2_MARKERS.filter((m) => JSON.stringify(exp.json || {}).includes(m)); u2.isolation.exportTaskCount = exp.json && Array.isArray(exp.json.tasks) ? exp.json.tasks.length : null; delete exp.json;
    // U3 普通用户访问管理端
    E._cur = 'u3.normal'; mark('u3.normal');
    const req = context.request;
    u3Normal = {};
    for (const p of ['/admin', '/admin/params', '/admin/audit', '/manage.html']) {
      try { const r = await req.get(BASE + p, { maxRedirects: 0, failOnStatusCode: false, timeout: 30000 }); const b = await r.text().catch(() => ''); u3Normal[p] = { status: r.status(), location: r.headers()['location'] || null, bytes: b.length, title: (/<title>([^<]*)<\/title>/i.exec(b) || [])[1] || null }; } catch (e) { u3Normal[p] = { error: String(e.message).slice(0, 160) }; }
    }
    // 普通用户 UI 中是否出现管理入口
    u3Normal.adminUIEntries = await page.evaluate(() => [...document.querySelectorAll('a,button')].filter((b) => b.offsetParent !== null && /管理平台|管理端|参数调台/.test(b.innerText || '') && !/管理员/.test(b.innerText || '')).map((b) => (b.innerText || '').trim().slice(0, 40)).slice(0, 8)).catch(() => []);
    E.u3.normal = u3Normal;
    step('u3.normal', { note: JSON.stringify(Object.fromEntries(Object.entries(u3Normal).filter(([k]) => k.startsWith('/')).map(([k, v]) => [k, v.status + (v.location ? '→' + v.location : '')]))) });
    // U2 登出
    E._cur = 'u2.logout';
    try {
      await openTab(page, 'mine', 1600);
      await page.locator('#logoutRow').click({ timeout: 5000 });
      await page.waitForURL(/user-login\.html/, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(700);
      u2.logout = { urlAfter: page.url(), ok: /user-login\.html/.test(page.url()) };
    } catch (e) { u2.logout = { error: String(e.message).slice(0, 200) }; }
  } catch (e) {
    u2.fatal = String((e && e.stack) || e).slice(0, 1500);
    note('U2 fatal: ' + String(e.message).slice(0, 300));
    try { u2.fatalShot = await shot(page, 'u2/99-fatal.png'); } catch { /* */ }
  } finally { await context.close().catch(() => {}); }
  return u2;
}
let u3Normal = {};

// ── U4: 768/1280 / 深浅 / 时区 ─────────────────────────────────────────────────
async function runResponsive(browser, { timezone = 'Asia/Shanghai', user = U1_USER, pass = U1_PASS } = {}) {
  const out = { viewports: {}, dark: {}, timezone: { primary: {}, }, notes: [] };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: timezone, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await context.newPage(); wire(page, 'responsive');
  try {
    E._cur = 'u4.login'; mark('u4.login');
    await loginViaUI(page, user, pass);
    await page.waitForTimeout(1200);
    await finishOnboarding(page, { walkThrough: false });
    // 时区主记录
    await goToday(page, 2600);
    out.timezone.primary = { timezone, at: nowIso(), heroDate: await t(page, '#heroDate', 120), heroTitle: await t(page, '#page-today .hero-t', 120), briefText: await t(page, '#briefText', 500), batchLabels: await page.locator('#todayBatchesList .tb-label, #todayBatchesList .tb-count, #todayBatchesList .tb-date').allInnerTexts().catch(() => []), tckText: clip(await t(page, '#tckToday', 400), 400) };
    // 各 viewport 关键页
    for (const vp of [{ w: 768, h: 900 }, { w: 1280, h: 900 }]) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.waitForTimeout(700);
      out.viewports[vp.w + 'x' + vp.h] = {};
      for (const tab of ['today', 'chat', 'tasks', 'memory', 'mine']) {
        E._cur = 'u4.vp.' + vp.w + '.' + tab;
        await openTab(page, tab, tab === 'today' ? 2200 : 1400);
        const st = await pageState(page);
        const shotPath = await shot(page, 'responsive/' + vp.w + '-' + tab + '.png');
        out.viewports[vp.w + 'x' + vp.h][tab] = { overflowX: st.overflowX, scrollW: st.scrollW, innerW: st.innerW, shot: shotPath };
        await page.waitForTimeout(200);
      }
    }
    // 深浅：390 恢复 + dark 模拟
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(900);
    E._cur = 'u4.dark';
    await goToday(page, 1800);
    const darkToday = await pageState(page);
    out.dark.today = { dataTheme: darkToday.dataTheme, bg: await page.evaluate(() => getComputedStyle(document.body).backgroundColor).catch(() => ''), shot: await shot(page, 'responsive/390-dark-today.png') };
    await openTab(page, 'chat', 900);
    out.dark.chat = { dataTheme: (await pageState(page)).dataTheme, shot: await shot(page, 'responsive/390-dark-chat.png') };
    await openTab(page, 'memory', 1700);
    out.dark.memory = { shot: await shot(page, 'responsive/390-dark-memory.png') };
    await page.emulateMedia({ colorScheme: 'light' });
    await context.close().catch(() => {});

    // 时区对照：LA（PST，UTC-8）→ 同一账号同一时刻打开 Today；业务日应为 Asia/Shanghai 的“今天”
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'America/Los_Angeles', colorScheme: 'light' });
    const p2 = await ctx2.newPage(); wire(p2, 'tz-la');
    try {
      E._cur = 'u4.tz.la'; mark('u4.tz.la');
      await loginViaUI(p2, user, pass);
      await p2.waitForTimeout(1000);
      await finishOnboarding(p2, { walkThrough: false });
      await goToday(p2, 2800);
      out.timezone.la = { timezone: 'America/Los_Angeles', at: nowIso(), browserLocal: await p2.evaluate(() => new Date().toString()), heroDate: await t(p2, '#heroDate', 160), briefText: await t(p2, '#briefText', 400), batchLabels: await p2.locator('#todayBatchesList .tb-label, #todayBatchesList .tb-count, #todayBatchesList .tb-date').allInnerTexts().catch(() => []), tckText: clip(await t(p2, '#tckToday', 400), 400), shot: await shot(p2, 'responsive/tz-la-today.png') };
    } catch (e) { out.timezone.la = { error: String(e.message).slice(0, 200) }; }
    await ctx2.close().catch(() => {});
  } catch (e) {
    out.error = String((e && e.stack) || e).slice(0, 800);
  } finally { await context.close().catch(() => {}); }
  return out;
}

// ── probes-only：只登录 beta05 再发指定探针（用于补测 extra）──────────────────
async function runProbesOnly(browser) {
  const probes = probeList();
  const out = { probes: [] };
  step('probesOnly.begin', { note: probes.map((p) => p.id).join(',') });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light' });
  const page = await context.newPage(); wire(page, 'probes');
  try {
    mark('probes.login'); E._cur = 'probes.login';
    await loginViaUI(page, U1_USER, U1_PASS);
    await page.waitForTimeout(1000);
    await finishOnboarding(page, { walkThrough: false });
    await openTab(page, 'chat', 1200);
    for (const p of probes) {
      E._cur = 'probe.' + p.id; log('probe → ' + p.id + ': ' + p.text);
      let r; try { r = await sendAndWait(page, p.text, { via: 'composer', shotName: 'probes/probe-' + p.id + '.png' }); } catch (e) { r = { text: p.text, error: String(e.message).slice(0, 300) }; }
      const rec = Object.assign({ id: p.id, kind: p.kind, at: nowIso() }, r); out.probes.push(rec); E.probes.push(rec);
      log('probe ← ' + p.id + ' ' + (rec.ms || 'ERR') + 'ms reply(' + (rec.replyChars || 0) + '): ' + String(rec.reply || rec.error || '').replace(/\s+/g, ' ').slice(0, 160));
    }
    out.artifactsAfter = await collectArtifacts(page, 'probesOnly_after');
    await shot(page, 'probes/99-after.png');
  } catch (e) { out.fatal = String((e && e.stack) || e).slice(0, 1000); } finally { await context.close().catch(() => {}); }
  return out;
}

// ── main ────────────────────────────────────────────────────────────────────────
(async () => {
  assertSafety();
  fs.mkdirSync(SHOTS, { recursive: true }); fs.mkdirSync(path.dirname(OUT), { recursive: true });
  log('user-walk phase=' + PHASE + ' base=' + BASE + ' mode=' + MODE + ' probes=' + PROBESET + ' out=' + OUT);
  // 健康检查（最多等 120s）
  const health = await waitFor(async () => {
    try { const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(4000) }); if (r.ok) { const j = await r.json(); return { ok: true, status: r.status, json: j }; } } catch { /* */ }
    return null;
  }, 120000, 1500);
  if (!health) { E.meta.health = { ok: false }; console.error('health 120s 未就绪：' + BASE); fs.writeFileSync(OUT, JSON.stringify(E, null, 2)); process.exit(1); }
  E.meta.health = { ok: true, status: health.status, json: health.json };
  log('health ok: ' + JSON.stringify(health.json && { status: health.json.status, db: health.json.db, readOnly: health.json.readOnly, uptimeSec: health.json.uptimeSec }));

  const browser = await chromium.launch({ headless: HEADLESS, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    if (MODE === 'all' || MODE === 'u1') await runU1(browser);
    if (MODE === 'all' || MODE === 'u2') await runU2(browser);
    if (MODE === 'probes') E.probesOnly = await runProbesOnly(browser);
    if (MODE === 'responsive') E.u1.responsive = await runResponsive(browser);
  } catch (e) {
    E.fatal = String((e && e.stack) || e).slice(0, 2000);
    console.error('FATAL', e);
  } finally { await browser.close().catch(() => {}); }
  E.meta.finishedAt = new Date().toISOString();
  E.meta.durationMs = Date.parse(E.meta.finishedAt) - Date.parse(E.meta.startedAt);
  // 摘要
  E.summary = {
    phase: PHASE, durationMs: E.meta.durationMs,
    steps: E.steps.length, pageErrors: E.network.pageErrors.length, badResponses: E.network.badResponses.length, requestFailures: E.network.requestFailures.length,
    probes: E.probes.map((p) => ({ id: p.id, ms: p.ms, replyChars: p.replyChars, timedOut: p.timedOut, error: p.error ? String(p.error).slice(0, 100) : undefined })),
    u1: { todayHeroDate: E.u1.today && E.u1.today.heroDate, batchLabels: E.u1.today && E.u1.today.batchLabels, memoryHits: E.u1.memory && E.u1.memory.sensitiveHits, logoutOk: E.u1.logout && E.u1.logout.ok },
    u2: { account: E.u2.account && E.u2.account.username, ownerId: E.u2.account && E.u2.account.ownerId, todayMarkers: E.u2.todayEmpty && E.u2.todayEmpty.markersFound, taskCount: E.u2.taskItems && E.u2.taskItems.length, factCount: E.u2.memItems && E.u2.memItems.length, fatal: E.u2.fatal ? String(E.u2.fatal).slice(0, 200) : undefined },
    fatal: E.fatal ? String(E.fatal).slice(0, 200) : undefined,
  };
  fs.writeFileSync(OUT, JSON.stringify(E, null, 2));
  log('EVIDENCE → ' + OUT + ' (' + fs.statSync(OUT).size + ' bytes)');
  log('SUMMARY ' + JSON.stringify(E.summary).slice(0, 1800));
})().catch((e) => { console.error('FATAL top', e); process.exit(1); });
