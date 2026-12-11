// ds-p1-push-consent.test.mjs —— P1-2 推送意愿总开关反例（DSH 冻结反例，主题：推送意愿）
// 基线：c278c1c（全量 1795 全绿；Codex 全局复盘 P1「通知总开关」：已订阅用户关闭「允许推送」，
//   监听器只写本地设置、服务端更新 0 次，随后收到的测试通知仍触发展示）。
// 用途：TDD 红灯——现在应失败（缺陷存在）；Codex 按本文件契约修复后，同一命令应转绿。
//   本文件只写测试、不改产品代码。
//
// 契约（本文件冻结；Codex 修复后须满足）：
//   1. 客户端同步：点击「允许推送」总开关（开→关 / 关→开）必须产生 ≥1 次服务端写入（不限于 localStorage）；
//      写入载荷须携带 enabled 布尔（false=关闭）；重新开启时还须携带用户选择的推送类型
//      （pushNow / pushBrief / pushRemind，取当前选择值）——服务端据此「仅恢复用户选择的订阅」。
//   2. 服务端意愿读写（读回）：POST /api/tomorrow/push {action:'consent', enabled:boolean} → 2xx
//      {ok:true, enabled:<持久化值>}；意愿按账号隔离持久化；关闭不得删除既有订阅（订阅保留）。
//   3. 送达门：手动入口 POST /api/tomorrow/push {action:'send'} 与守护入口 guardianTick，
//      在意愿=关闭时不得发出通知：传输调用 0 次、发送计数 0，响应须显式 skipped/blocked
//      （reason/文案含 consent/意愿/blocked 语义）；重新开启后恢复送达（同一订阅端点恢复投递）。
// 现状基线（红的原因）：public/tomorrow.html:4716 开关监听器只调 save() 写 localStorage（本地开关，
//   无服务端写入）；app/api/tomorrow/push/route.js:30 只认 {endpoint} 与 {action:'send'}，无 consent 动作；
//   server/tomorrow/pushService.js:262 deliver 与 server/tomorrow/pushGuardian.js:59 guardianTick 均不读意愿。
// 对应 Codex 验收条件：覆盖既有订阅，并分别走手动入口与守护入口；关闭后发送计数为 0，刷新后仍关闭，
//   再次开启时仅恢复用户选择的订阅。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-p1-push-consent-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  P5_SESSION_SECRET: 'ds-p1-push-consent-fixture-secret',
  SCHEDULER_ENABLED: '0',
  TOMORROW_PLANNER_MODE: 'rule',
  REAL_MODEL_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
// store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：本文件要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        const resolved = [base, base + '.js', path.join(base, 'index.js')].find((candidate) =>
          fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

// 传输替身：在导入 push 路由之前安装（路由模块在 import 时创建默认推送服务并把 fetchImpl 绑定到
// 当时的 globalThis.fetch），所有发送路径（手动入口/守护入口）的传输都经此计数。
const transport = { calls: [], impl: async () => new Response(null, { status: 201 }) };
globalThis.fetch = async (url, opts) => { transport.calls.push(String(url)); return transport.impl(url, opts); };
const resetTransport = () => { transport.calls.length = 0; transport.impl = async () => new Response(null, { status: 201 }); };

const { provisionAccount } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'authn', 'index.js')).href);
const { guardianTick } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushGuardian.js')).href);
const { createPushService } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushService.js')).href);
const loadRoute = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const HANDLERS = {
  login: await loadRoute('authn/login'),
  push: await loadRoute('push'),
  plan: await loadRoute('plan'),
  confirm: await loadRoute('plan/confirm'),
};
const PATHS = {
  login: '/api/tomorrow/authn/login',
  push: '/api/tomorrow/push',
  plan: '/api/tomorrow/plan',
  confirm: '/api/tomorrow/plan/confirm',
};

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ---------- 通用夹具 ----------
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function callRoute(name, { method = 'GET', cookie, body } = {}) {
  const origin = 'http://127.0.0.1:3912';
  const headers = {
    ...(cookie ? { cookie } : {}),
    ...(method === 'GET' ? {} : { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin }),
  };
  const request = new Request(origin + PATHS[name], {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await HANDLERS[name][method](request, { params: Promise.resolve({}) });
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch (_) { /* 非 JSON 响应 */ }
  return { status: response.status, headers: Object.fromEntries(response.headers), raw, json };
}

// 双账号：真实账号（provisionAccount + 登录 cookie），意愿与送达都按账号隔离
async function provision(name) {
  const username = 'p1-consent-' + name;
  const password = 'fixture-passphrase-' + name;
  const created = await provisionAccount({ username, password });
  assert.equal(created.ok, true, 'provisionAccount ' + name + ' 失败');
  const login = await callRoute('login', { method: 'POST', body: { username, password } });
  assert.equal(login.status, 200, 'login ' + name + ' 失败：' + login.raw);
  const cookie = String(login.headers['set-cookie'] || '').split(';', 1)[0];
  assert.ok(cookie.startsWith('tomorrow_session='), 'login 应回会话 cookie');
  return { ownerId: created.ownerId, auth: { cookie } };
}

async function subscribe(auth, endpoint) {
  const key = crypto.createECDH('prime256v1');
  key.generateKeys();
  const body = {
    endpoint,
    keys: { p256dh: key.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
  };
  const r = await callRoute('push', { ...auth, method: 'POST', body });
  assert.equal(r.status, 200, '订阅失败：' + r.raw);
  return body;
}

let opSeq = 0;
async function seedPlan(auth, text) {
  const operationId = 'p1consent-op-' + (++opSeq);
  const preview = await callRoute('plan', { ...auth, method: 'POST', body: { text, operationId } });
  assert.equal(preview.status, 200, '计划预览失败：' + preview.raw);
  const decision = { operationId: preview.json.operationId, decision: 'approved', draftVersion: preview.json.draftVersion };
  const confirmed = await callRoute('confirm', { ...auth, method: 'POST', body: decision });
  assert.equal(confirmed.status, 200, '计划确认失败：' + confirmed.raw);
  assert.match(String(confirmed.json.taskId || ''), /^plan-/, '确认应产出任务：' + confirmed.raw);
  return confirmed.json.taskId;
}

const setConsent = (auth, enabled) => callRoute('push', { ...auth, method: 'POST', body: { action: 'consent', enabled } });
const sendPush = (auth) => callRoute('push', { ...auth, method: 'POST', body: { action: 'send' } });
const sentOf = (r) => (Array.isArray(r.json && r.json.sent) ? r.json.sent : []);
const BLOCK_MARKER = /consent|意愿|允许推送|blocked|已关闭|off/i;

// ---------- 客户端载荷解析（payload 可能是对象或 JSON 字符串） ----------
const asObj = (p) => (typeof p === 'string'
  ? (() => { try { return JSON.parse(p); } catch (_) { return null; } })()
  : (p && typeof p === 'object' ? p : null));
const enabledOf = (p) => {
  const o = asObj(p);
  if (!o) return null;
  for (const k of ['enabled', 'consent', 'allowPush']) if (typeof o[k] === 'boolean') return o[k];
  if (o.notify && typeof o.notify === 'object' && typeof o.notify.enabled === 'boolean') return o.notify.enabled;
  return null;
};
const typeChoicesOf = (p) => {
  const o = asObj(p);
  if (!o) return null;
  const src = o.notify && typeof o.notify === 'object' ? o.notify : o;
  if (['pushNow', 'pushBrief', 'pushRemind'].every((k) => typeof src[k] === 'boolean')) {
    return { pushNow: src.pushNow, pushBrief: src.pushBrief, pushRemind: src.pushRemind };
  }
  return null;
};

// 客户端夹具：跑 tomorrow.html 里真实的 save() 与总开关监听块（DOM/浏览器 API 替身），
// 捕获产品代码发往服务端的写入（TomorrowAPI.post / fetch）。
function clientHarness(initialNotify) {
  const html = tomorrowPageSource();
  const saveFn = (html.match(/function save\(\)\{[^\n]+/) || [])[0];
  assert.ok(saveFn, 'tomorrow.html 未找到 save() 定义');
  const start = html.indexOf('var notifyMasterBtn = ');
  const end = html.indexOf('var calViewAllBtn = ', start);
  assert.ok(start > 0 && end > start, 'tomorrow.html 未找到通知总开关监听块');
  const posts = [], fetches = [], localWrites = [], callbacks = {};
  const ctx = {
    S: { notify: { ...initialNotify }, prefs: {} },
    LS_KEY: 'tomorrow.v1',
    localStorage: { setItem: (k, v) => { localWrites.push({ k, v }); } },
    showToast: () => {},
    renderNotify: () => {},
    NOTIFY_DEFS: [
      { key: 'pushNow', label: '判断结果到了就推', short: '判断结果' },
      { key: 'pushBrief', label: '早报按时推', short: '早报' },
      { key: 'pushRemind', label: '任务到期提醒', short: '到期提醒' },
    ],
    TomorrowAPI: {
      post: (url, body) => { posts.push({ url, body }); return Promise.resolve(true); },
      del: (url) => { posts.push({ url, body: null }); return Promise.resolve(true); },
      endpoints: new Proxy({}, { get: () => '/api/tomorrow/push' }),
      base: () => 'http://127.0.0.1:3000',
    },
    fetch: (url, opts) => { fetches.push({ url, body: opts && opts.body }); return Promise.resolve({ ok: true, status: 200, json: async () => ({}) }); },
    $: (sel) => ({ addEventListener: (name, cb) => { callbacks[sel + name] = cb; } }),
    console,
  };
  vm.runInNewContext(saveFn + '\n' + html.slice(start, end), ctx);
  return { ctx, posts, fetches, localWrites, clickMaster: () => { callbacks['#notifyMasterclick'](); } };
}
const allCallsOf = (page) => [
  ...page.posts.map((p) => ({ body: p.body })),
  ...page.fetches.map((f) => ({ body: f.body })),
];

// ================ 契约 1：客户端同步（不只本地） ================

test('P1-2 [契约1·断言1] 关闭「允许推送」必须同步服务端：产生服务端写入且携带 enabled:false', async () => {
  const page = clientHarness({ enabled: true, pushNow: true, pushBrief: false, pushRemind: true });
  page.clickMaster(); // 开 → 关
  await flush();
  await flush();
  assert.equal(page.ctx.S.notify.enabled, false, '开关本身应翻转为关');
  assert.ok(page.localWrites.length >= 1, '本地持久化仍在（本地照旧，但不得「只写本地」）');
  const calls = allCallsOf(page);
  assert.ok(calls.length >= 1, '关闭总开关必须产生 ≥1 次服务端写入（缺陷现状：服务端更新 0 次）');
  assert.ok(calls.some((c) => enabledOf(c.body) === false), '服务端写入载荷必须携带 enabled:false（关闭意愿）');
});

test('P1-2 [契约1·验收] 重新开启同步 enabled:true，并携带用户选择的推送类型（仅恢复用户选择的订阅）', async () => {
  const chosen = { pushNow: true, pushBrief: false, pushRemind: true };
  const page = clientHarness({ enabled: true, ...chosen });
  page.clickMaster(); // 开 → 关
  await flush();
  page.clickMaster(); // 关 → 开
  await flush();
  await flush();
  assert.equal(page.ctx.S.notify.enabled, true, '开关本身应翻转为开');
  const onCalls = allCallsOf(page).filter((c) => enabledOf(c.body) === true);
  assert.ok(onCalls.length >= 1, '重新开启必须产生携带 enabled:true 的服务端写入');
  assert.ok(onCalls.some((c) => {
    const ch = typeChoicesOf(c.body);
    return ch && ch.pushNow === chosen.pushNow && ch.pushBrief === chosen.pushBrief && ch.pushRemind === chosen.pushRemind;
  }), '重新开启的写入须携带用户选择的推送类型（pushNow/pushBrief/pushRemind 当前值）');
});

// ================ 契约 2：服务端意愿读写（读回）与账号隔离 ================

test('P1-2 [契约2·断言1] 服务端意愿读回：POST consent 关闭 → 读回 false；开启 → 读回 true', async () => {
  const acc = await provision('s1');
  const off = await setConsent(acc.auth, false);
  assert.ok(off.status >= 200 && off.status < 300, 'consent 关闭写入应成功（缺陷现状：400 demo.invalid_input）：' + off.raw);
  assert.equal(off.json && off.json.enabled, false, '服务端读回意愿必须为关闭（不只本地）：' + off.raw);
  const on = await setConsent(acc.auth, true);
  assert.ok(on.status >= 200 && on.status < 300, 'consent 开启写入应成功：' + on.raw);
  assert.equal(on.json && on.json.enabled, true, '服务端读回意愿必须为开启：' + on.raw);
});

// ================ 契约 3：送达门（手动入口 / 守护入口） ================

test('P1-2 [契约3·断言2] 手动入口：意愿关闭后发送计数 0、传输调用 0、响应显式 skipped/blocked', async () => {
  const acc = await provision('s2');
  await subscribe(acc.auth, 'https://push.invalid/s2-' + acc.ownerId);
  await seedPlan(acc.auth, '明天整理周计划材料');
  const off = await setConsent(acc.auth, false);
  assert.ok(off.status >= 200 && off.status < 300, 'consent 关闭写入失败：' + off.raw);
  resetTransport();
  const send = await sendPush(acc.auth);
  assert.equal(transport.calls.length, 0, '意愿关闭时不得调用推送传输（缺陷现状：仍送达）');
  assert.equal(sentOf(send).length, 0, '发送计数必须为 0：' + send.raw);
  assert.match(send.raw, BLOCK_MARKER, '响应须显式说明 skipped/blocked（consent/意愿/blocked 语义）：' + send.raw);
});

test('P1-2 [契约3·断言3] 手动入口：意愿开启（未关闭）时正常发送（对照组，现行基线应绿）', async () => {
  const acc = await provision('s3');
  const endpoint = 'https://push.invalid/s3-' + acc.ownerId;
  await subscribe(acc.auth, endpoint);
  await seedPlan(acc.auth, '明天整理合同清单');
  resetTransport();
  const send = await sendPush(acc.auth);
  assert.equal(send.status, 200, '开态发送应成功：' + send.raw);
  assert.ok(sentOf(send).length >= 1, '开态至少发出 1 条：' + send.raw);
  assert.ok(transport.calls.some((u) => u === endpoint), '传输应调用该账号的订阅端点');
});

test('P1-2 [契约3·验收] 重新开启恢复送达；关闭期间订阅保留（仅恢复用户选择的订阅）', async () => {
  const acc = await provision('s4');
  const endpoint = 'https://push.invalid/s4-' + acc.ownerId;
  await subscribe(acc.auth, endpoint);
  await seedPlan(acc.auth, '明天整理会议纪要');
  assert.ok((await setConsent(acc.auth, false)).status < 300, 'consent 关闭写入失败');
  resetTransport();
  const offSend = await sendPush(acc.auth);
  assert.equal(transport.calls.length, 0, '关闭后不得调用传输');
  assert.equal(sentOf(offSend).length, 0, '关闭后发送计数必须为 0');
  const subs = createPushService({ env: process.env }).listByActor(acc.ownerId);
  assert.equal(subs.length, 1, '关闭意愿不得删除既有订阅（订阅保留，供恢复）');
  assert.ok((await setConsent(acc.auth, true)).status < 300, 'consent 开启写入失败');
  const onSend = await sendPush(acc.auth);
  assert.ok(sentOf(onSend).length >= 1, '重新开启后应恢复送达：' + onSend.raw);
  assert.ok(transport.calls.some((u) => u === endpoint), '恢复的送达应回到同一订阅端点');
});

test('P1-2 [契约2·断言4] 双账号隔离：A 关闭不发送，B 不受影响照常送达', async () => {
  const a = await provision('s5a');
  const b = await provision('s5b');
  const epA = 'https://push.invalid/s5a-' + a.ownerId;
  const epB = 'https://push.invalid/s5b-' + b.ownerId;
  await subscribe(a.auth, epA);
  await subscribe(b.auth, epB);
  await seedPlan(a.auth, '明天整理A组档案');
  await seedPlan(b.auth, '明天整理B组档案');
  assert.ok((await setConsent(a.auth, false)).status < 300, 'A 关闭意愿写入失败');
  resetTransport();
  const sendA = await sendPush(a.auth);
  assert.equal(transport.calls.length, 0, 'A 关闭后不得发出通知');
  assert.equal(sentOf(sendA).length, 0, 'A 关闭后发送计数必须为 0');
  assert.match(sendA.raw, BLOCK_MARKER, 'A 的响应须显式 skipped/blocked：' + sendA.raw);
  const sendB = await sendPush(b.auth);
  assert.ok(sentOf(sendB).length >= 1, 'B 不受 A 影响，应正常送达：' + sendB.raw);
  assert.ok(transport.calls.every((u) => u === epB), '传输调用只能命中 B 的订阅端点，不得命中 A');
});

test('P1-2 [契约3·断言2] 守护入口：意愿关闭不发送、显式跳过；重新开启恢复送达', async () => {
  const acc = await provision('s6');
  const endpoint = 'https://push.invalid/s6-' + acc.ownerId;
  await subscribe(acc.auth, endpoint);
  await seedPlan(acc.auth, '明天整理健康记录');
  assert.ok((await setConsent(acc.auth, false)).status < 300, 'consent 关闭写入失败');
  resetTransport();
  const offTick = await guardianTick({ actor: acc.ownerId, env: process.env });
  assert.equal(transport.calls.length, 0, '守护入口在意愿关闭时不得调用传输');
  assert.equal((Array.isArray(offTick.sent) ? offTick.sent : []).length, 0, '守护发送计数必须为 0');
  assert.match(JSON.stringify(offTick), BLOCK_MARKER, '守护入口须显式 skipped/blocked：' + JSON.stringify(offTick));
  assert.ok((await setConsent(acc.auth, true)).status < 300, 'consent 开启写入失败');
  const onTick = await guardianTick({ actor: acc.ownerId, env: process.env });
  assert.ok((Array.isArray(onTick.sent) ? onTick.sent : []).length >= 1, '重新开启后守护入口恢复送达：' + JSON.stringify(onTick));
  assert.ok(transport.calls.some((u) => u === endpoint), '恢复的守护送达应回到同一订阅端点');
});
