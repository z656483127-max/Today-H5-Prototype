// onboarding-state.test.mjs —— task-130：引导持久化修复回归。
// 覆盖：
//   1) /api/tomorrow/settings 新增 onboardingDone：默认 null、布尔写读、「已引导：是/否」固定行、非法类型 400 不落库、
//      不破坏 theme/fontSize/voice、重复写不积压；双 owner 隔离（A 的 true 不泄漏给 B，B 写不覆盖 A）。
//   2) 本地退出/切号：真实执行 public/authn.js clearOwnerCache（storage 广播 → reload(clear)）、
//      user-login.html onLoginSuccess（真实函数）与 tomorrow-chat.js logoutRow 退出 IIFE：
//      保留本账号 tm-onboarded.<owner>/tm-perm-seen.<owner>，仍清数据缓存/旧全局键，不串其它 owner。
//   3) boot 启动门（真实 obBootGate + obApplyServerDone + 真实 boot 块）：server onboardingDone=true 时先隐藏、
//      GET settings、写本地两标记 + S.onboarded、跳过引导/权限补看；false/null/读取失败回退本地完整三步；
//      本地已完成未看权限仍走一次 permOnly；已完成已看权限/深链/离线不请求 settings 且不误弹；只启动一次。
//   4) 完成回调持久化：真实执行 obComplete 与 obPermOnlyFinish → TomorrowAPI.syncSettings({onboardingDone:true})；
//      同步失败静默不影响本地完成。
// 隔离：mkdtemp 临时 SQLite/Authn DB；不写主仓 data、不启服务、不联网、不读 .env。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onboarding-state-'));
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene-state.json'),
  TOMORROW_PROFILE_PATH: path.join(dir, 'profile.json'),
  TOMORROW_ROUTINES_PATH: path.join(dir, 'routines.json'),
  TOMORROW_MEMORY_FILES_PATH: path.join(dir, 'memory-files.json'),
  TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'voice-notes.json'),
  TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dir, 'work-notifications.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_CONVERSATIONS_PATH: path.join(dir, 'conversations.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_WORK_ARTIFACTS_PATH: path.join(dir, 'work-artifacts.json'),
  TOMORROW_QUOTA_PATH: path.join(dir, 'quota.json'),
  TOMORROW_X9_PATH: path.join(dir, 'x9.json'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ORIGIN: 'https://fixture.test',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  MANAGE_BYPASS: '0',
  P5_SESSION_SECRET: 'onboarding-state-test-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
});
for (const key of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_HABITS', 'TOMORROW_ASR_ENABLED', 'TOMORROW_TTS_ENABLED',
  'DASHSCOPE_API_KEY', 'VOLC_TTS_APP_ID', 'VOLC_TTS_ACCESS_TOKEN', 'PUSH_VAPID_PRIVATE']) delete process.env[key];

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const authn = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'authn', 'index.js')).href);
const authnStore = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'authn', 'store.js')).href);
const p5Auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const persistence = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'persistence.js')).href);
const settingsRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'settings', 'route.js')).href);

const PASS = 'onboarding-state-pass-1';
function setAccountCreatedAt(ownerId, createdAt) {
  authnStore.withAuthDatabase(process.env, (db) => {
    db.prepare('UPDATE accounts SET created_at = ? WHERE owner_id = ?').run(createdAt, ownerId);
  });
}
// 默认把测试账号显式标成「cutoff 之后注册的新账号」，避免依赖运行机器时钟；老账号测试单独传 cutoff 之前/缺失。
async function createOwner(username, createdAt = settingsRoute.ONBOARDING_ACCOUNT_EPOCH_MS + 3600_000) {
  const created = await authn.provisionAccount({ username, password: PASS });
  assert.equal(created.ok, true, 'provision ' + username + ': ' + JSON.stringify(created));
  setAccountCreatedAt(created.ownerId, createdAt);
  const login = await authn.loginAccount({ username, password: PASS });
  assert.equal(login.ok, true, 'login ' + username + ': ' + JSON.stringify(login));
  return { username, ownerId: created.ownerId, cookie: 'tomorrow_session=' + login.token };
}
const ownerA = await createOwner('onboard-owner-a');
const ownerB = await createOwner('onboard-owner-b');
const ownerC = await createOwner('onboard-owner-c');

const settingsReq = (method, { cookie, body } = {}) => new Request('https://fixture.test/api/tomorrow/settings', {
  method,
  headers: { 'content-type': 'application/json', origin: 'https://fixture.test', 'x-requested-with': 'fetch', ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
async function getSettings(cookie) {
  const res = await settingsRoute.GET(settingsReq('GET', { cookie }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function postSettings(cookie, body) {
  const res = await settingsRoute.POST(settingsReq('POST', { cookie, body }));
  return { status: res.status, body: await res.json().catch(() => null) };
}

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const readSource = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const chat = readSource('public/js/tomorrow-chat.js');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const waitFor = async (predicate, label, timeoutMs = 3000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待超时：' + label);
};

// ── 1. settings onboardingDone：默认 null / 布尔读写 / 非法 400 / 不破坏 theme 等 ───────────────
test('settings onboardingDone：默认 null；写 true/false 读回布尔；固定行「已引导：是/否」；非法类型 400 不落库；不破坏 theme/fontSize/voice', async () => {
  const initial = await getSettings(ownerA.cookie);
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  assert.equal(initial.body.object, 'settings');
  assert.equal(initial.body.onboardingDone, null, '未设置默认 null（不猜默认值）');
  assert.deepEqual(initial.body.voice, { asr: null, tts: null, read: null }, '既有 voice 形状保持');
  assert.equal(initial.body.theme, null);
  assert.equal(initial.body.fontSize, null);

  // 非法类型：字符串/数字/null/对象/数组/中文都不收；400 且不落库。
  for (const bad of ['true', 'false', 1, 0, null, {}, [], '是']) {
    const res = await postSettings(ownerA.cookie, { onboardingDone: bad });
    assert.equal(res.status, 400, '非法 onboardingDone 应 400: ' + JSON.stringify(bad));
    assert.equal(res.body.object, 'error');
    assert.equal(res.body.code, 'demo.invalid_input');
  }
  const afterBad = await getSettings(ownerA.cookie);
  assert.equal(afterBad.body.onboardingDone, null, '非法类型不得落库');

  // 先写 theme/fontSize/voice（旧字段），再只写 onboardingDone：旧字段不得被覆盖/清空。
  let written = await postSettings(ownerA.cookie, { theme: 'dark', fontSize: 'large', voice: { asr: true, tts: false, read: true } });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(written.body.theme, 'dark');
  assert.equal(written.body.fontSize, 'large');
  assert.deepEqual(written.body.voice, { asr: true, tts: false, read: true });
  assert.equal(written.body.onboardingDone, null);

  written = await postSettings(ownerA.cookie, { onboardingDone: true });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(written.body.onboardingDone, true);
  assert.equal(written.body.theme, 'dark', '写 onboardingDone 不得破坏 theme');
  assert.equal(written.body.fontSize, 'large', '写 onboardingDone 不得破坏 fontSize');
  assert.deepEqual(written.body.voice, { asr: true, tts: false, read: true }, '写 onboardingDone 不得破坏 voice');

  let read = await getSettings(ownerA.cookie);
  assert.equal(read.body.onboardingDone, true);
  assert.equal(read.body.theme, 'dark');
  assert.equal(read.body.fontSize, 'large');
  assert.deepEqual(read.body.voice, { asr: true, tts: false, read: true });

  // 落库形态：固定 id setting-onboarding，文本「已引导：是」，owner 正确。
  let rows = persistence.storeForOwner(ownerA.ownerId).explicitPrefs.listByOwner(ownerA.ownerId);
  let row = rows.find((x) => x.id === 'setting-onboarding');
  assert.ok(row, '应写入固定 id setting-onboarding');
  assert.equal(row.text, '已引导：是');
  assert.equal(row.ownerId, ownerA.ownerId);

  // 显式 false：读回 false（不是 null），theme 仍保留；再次 true 复用同一行不积压。
  written = await postSettings(ownerA.cookie, { onboardingDone: false });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(written.body.onboardingDone, false);
  assert.equal(written.body.theme, 'dark', '写 onboardingDone=false 不得破坏 theme');
  read = await getSettings(ownerA.cookie);
  assert.equal(read.body.onboardingDone, false);
  rows = persistence.storeForOwner(ownerA.ownerId).explicitPrefs.listByOwner(ownerA.ownerId);
  row = rows.find((x) => x.id === 'setting-onboarding');
  assert.equal(row.text, '已引导：否');

  written = await postSettings(ownerA.cookie, { onboardingDone: true });
  assert.equal(written.status, 200);
  assert.equal(written.body.onboardingDone, true);
  rows = persistence.storeForOwner(ownerA.ownerId).explicitPrefs.listByOwner(ownerA.ownerId);
  assert.equal(rows.filter((x) => x.id === 'setting-onboarding').length, 1, '重复写 onboardingDone 不应积压重复行');
  assert.equal(rows.find((x) => x.id === 'setting-onboarding').text, '已引导：是');

  // 只写 theme 也不影响 onboardingDone；既有「无字段」仍 400。
  written = await postSettings(ownerA.cookie, { theme: 'light' });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(written.body.theme, 'light');
  assert.equal(written.body.onboardingDone, true, '写 theme 不得清掉 onboardingDone');
  const empty = await postSettings(ownerA.cookie, {});
  assert.equal(empty.status, 400);
  assert.equal(empty.body.code, 'demo.invalid_input');
});

// ── 2. settings onboardingDone owner 隔离 ────────────────────────────────────────────────
test('settings onboardingDone owner 隔离：A 的 true 不泄漏给 B；B 写 false/theme 不覆盖 A；两账号各自固定行独立', async () => {
  // B 初始：A 此前已写 true/light 等，不得泄漏。
  let b = await getSettings(ownerB.cookie);
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.onboardingDone, null, 'B 未写 → null，不得读到 A 的 onboardingDone');
  assert.equal(b.body.theme, null, 'B 未写 → theme null，不得读到 A 的 theme');

  // A 明确写 dark + onboardingDone true。
  const wa = await postSettings(ownerA.cookie, { theme: 'dark', onboardingDone: true });
  assert.equal(wa.status, 200, JSON.stringify(wa.body));
  assert.equal(wa.body.theme, 'dark');
  assert.equal(wa.body.onboardingDone, true);

  // B 仍不受影响。
  b = await getSettings(ownerB.cookie);
  assert.equal(b.body.onboardingDone, null, 'A 写入后 B 仍应为 null（owner 隔离）');
  assert.equal(b.body.theme, null);

  // B 写自己的 light + onboardingDone false。
  const wb = await postSettings(ownerB.cookie, { theme: 'light', onboardingDone: false });
  assert.equal(wb.status, 200, JSON.stringify(wb.body));
  assert.equal(wb.body.theme, 'light');
  assert.equal(wb.body.onboardingDone, false);

  // A 的 true/dark 不被 B 覆盖；B 的 false 读回 false（不是 null）。
  const a = await getSettings(ownerA.cookie);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.onboardingDone, true, 'B 写 false 不得覆盖 A 的 true');
  assert.equal(a.body.theme, 'dark', 'B 写 theme 不得覆盖 A 的 theme');
  b = await getSettings(ownerB.cookie);
  assert.equal(b.body.onboardingDone, false, 'B 显式 false 读回 false');
  assert.equal(b.body.theme, 'light');

  // 两个 owner 各有一行 setting-onboarding，互不覆盖。
  const rowsA = persistence.storeForOwner(ownerA.ownerId).explicitPrefs.listByOwner(ownerA.ownerId);
  const rowsB = persistence.storeForOwner(ownerB.ownerId).explicitPrefs.listByOwner(ownerB.ownerId);
  assert.equal(rowsA.find((x) => x.id === 'setting-onboarding').text, '已引导：是');
  assert.equal(rowsB.find((x) => x.id === 'setting-onboarding').text, '已引导：否');
  assert.notEqual(ownerA.ownerId, ownerB.ownerId);
});

// ── 2b. MANAGE_BYPASS=1（管理 CAS 权威）下 onboardingDone 同样可写读、不破坏 theme ──────────────
test('settings onboardingDone：MANAGE_BYPASS=1 管理 CAS 路径也可写读（与 theme 同批），旧 CAS 冲突 409 不产生半写', async () => {
  const oldBypass = process.env.MANAGE_BYPASS;
  process.env.MANAGE_BYPASS = '1';
  try {
    const c0 = await getSettings(ownerC.cookie);
    assert.equal(c0.status, 200, JSON.stringify(c0.body));
    assert.equal(c0.body.onboardingDone, null);
    // 授予 preferences.edit（管理 CAS 写入需要）
    const snap = persistence.store.managementPreferences.read(ownerC.ownerId).snapshot;
    const granted = persistence.store.managementPreferences.compareAndSet({
      actor: ownerC.ownerId, operationId: 'onboarding-grant-preferences', expectedVersion: snap.version, expectedHash: snap.contentHash,
      payload: { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: 0 }, nowMs: Date.now(),
    });
    assert.equal(granted.ok, true, JSON.stringify(granted));
    const before = await getSettings(ownerC.cookie);
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.ok(Number.isSafeInteger(before.body.version) && typeof before.body.contentHash === 'string', 'MANAGE_BYPASS=1 读回应带 CAS 快照');
    const body = {
      theme: 'dark', onboardingDone: true,
      operationId: 'onboarding-manage-write-1', expectedVersion: before.body.version, expectedHash: before.body.contentHash,
    };
    const written = await postSettings(ownerC.cookie, body);
    assert.equal(written.status, 200, JSON.stringify(written.body));
    assert.equal(written.body.onboardingDone, true);
    assert.equal(written.body.theme, 'dark');
    const read = await getSettings(ownerC.cookie);
    assert.equal(read.body.onboardingDone, true);
    assert.equal(read.body.theme, 'dark');
    // 旧快照/旧 operationId 重放/冲突：409 且不半写（onboardingDone 仍 true）。
    const stale = await postSettings(ownerC.cookie, { ...body, theme: 'light', onboardingDone: false, operationId: 'onboarding-manage-stale' });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    const after = await getSettings(ownerC.cookie);
    assert.equal(after.body.onboardingDone, true);
    assert.equal(after.body.theme, 'dark');
  } finally {
    process.env.MANAGE_BYPASS = oldBypass === undefined ? '0' : oldBypass;
  }
});

// ── 前端 vm 工具：真实加载/执行源码函数（不启浏览器） ─────────────────────────────────────
function braceBlock(src, openIndex) {
  let depth = 0;
  let mode = 'code';
  for (let i = openIndex; i < src.length; i += 1) {
    const ch = src[i];
    const nx = src[i + 1];
    if (mode === 'code') {
      if (ch === "'" || ch === '"' || ch === '`') { mode = ch; continue; }
      if (ch === '/' && nx === '/') { mode = 'line'; i += 1; continue; }
      if (ch === '/' && nx === '*') { mode = 'block'; i += 1; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; if (depth === 0) return src.slice(openIndex, i + 1); }
    } else if (mode === 'line') {
      if (ch === '\n') mode = 'code';
    } else if (mode === 'block') {
      if (ch === '*' && nx === '/') { mode = 'code'; i += 1; }
    } else {
      if (ch === '\\') { i += 1; continue; }
      if (ch === mode) mode = 'code';
    }
  }
  assert.fail('括号未闭合 @ ' + openIndex);
}

function fnSource(src, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, '找不到函数 ' + name);
  const open = src.indexOf('{', m.index + m[0].length);
  assert.ok(open > 0, name + ' 缺函数体');
  return src.slice(m.index, open) + braceBlock(src, open);
}

function extractIife(src, marker) {
  const at = src.indexOf(marker);
  assert.ok(at >= 0, '找不到 IIFE 标记：' + marker);
  const start = src.indexOf('(function(){', at);
  assert.ok(start >= 0, '标记后找不到 IIFE：' + marker);
  const open = src.indexOf('{', start);
  return '(function()' + braceBlock(src, open) + ')();';
}

function makeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    dump() { return Object.fromEntries(map.entries()); },
  };
}

function baseMarkerSeed() {
  return {
    'tm-owner': 'owner-a',
    'tomorrow.v1.owner-a': '{"v":4,"onboarded":true}',
    'tomorrow.v1.owner-b': '{"v":4,"onboarded":true}',
    'tm-onboarded.owner-a': '1',
    'tm-perm-seen.owner-a': '1',
    'tm-onboarded.owner-b': '1',
    'tm-perm-seen.owner-b': '1',
    'tm-onboarded._': '1',
    'tm-perm-seen._': '1',
    'tm-layout-adopted': '1',
    'tm-layout-adopted.owner-a': '1',
    'tm-brief-len': 'short',
    'tm-brief-len.owner-a': 'short',
    'tm-push-guide': '1',
    'tm-task-view': 'week',
    'tm-nomem': '1',
    'tm-tips-seen': '1',
    'tm-tf-done': '1',
    'tck.autogen.owner-a.1': 'x',
    'tck.autogen.owner-a.2': 'y',
    'tck.autogen.legacy': 'z',
    'tomorrow.owner.owner-a.notes': 'private-a',
    'tomorrow.owner.owner-b.notes': 'private-b',
    'unrelated.key': 'keep',
  };
}

// ── 3. public/authn.js clearOwnerCache：真实加载执行（storage 广播 → reload(clear)） ─────────
test('authn.js clearOwnerCache：退出/跨标签会话变更保留本账号 tm-onboarded/tm-perm-seen，仍清数据缓存；其它账号与无关键不动', () => {
  const authnSrc = readSource('public/authn.js');
  const storage = makeStorage(baseMarkerSeed());
  let reloaded = 0;
  const location = { pathname: '/tomorrow.html', search: '', href: 'https://fixture.test/tomorrow.html', reload() { reloaded += 1; } };
  const winListeners = {};
  const win = { fetch: () => Promise.resolve(new Response('{}', { status: 200 })), addEventListener(type, fn) { (winListeners[type] || (winListeners[type] = [])).push(fn); } };
  const document = {
    documentElement: { dataset: { authOwner: 'owner-a' }, style: {} },
    addEventListener() {}, getElementById() { return null; }, visibilityState: 'visible',
  };
  const ctx = vm.createContext({ window: win, document, location, localStorage: storage, URL, Headers: class {}, Response, console, Promise, setTimeout, clearTimeout });
  vm.runInContext(authnSrc, ctx);
  assert.equal(typeof winListeners.storage?.[0], 'function', 'authn.js 应注册 storage 监听');

  // 模拟另一标签页退出/切号广播 session-change → reload({clear:true}) → clearOwnerCache()
  winListeners.storage[0]({ key: 'tomorrow.authn.session-change' });
  assert.equal(reloaded, 1, '应触发 reload');
  const all = storage.dump();

  // 必须保留：本账号纯布尔引导/权限标记；其它账号数据与无关键不受影响。
  for (const k of ['tm-onboarded.owner-a', 'tm-perm-seen.owner-a', 'tm-onboarded.owner-b', 'tm-perm-seen.owner-b',
    'tomorrow.v1.owner-b', 'tomorrow.owner.owner-b.notes', 'unrelated.key']) {
    assert.ok(Object.prototype.hasOwnProperty.call(all, k), '不应清除 ' + k);
  }
  assert.equal(all['tm-onboarded.owner-a'], '1');
  assert.equal(all['tm-perm-seen.owner-a'], '1');

  // 仍必须清除：账号数据缓存、旧全局键、tck 自动生成、本账号前缀数据、tm-owner 本身。
  for (const k of ['tm-owner', 'tomorrow.v1.owner-a', 'tm-layout-adopted', 'tm-layout-adopted.owner-a',
    'tm-brief-len', 'tm-brief-len.owner-a', 'tm-push-guide', 'tm-task-view', 'tm-nomem', 'tm-tips-seen', 'tm-tf-done',
    'tck.autogen.owner-a.1', 'tck.autogen.owner-a.2', 'tck.autogen.legacy', 'tomorrow.owner.owner-a.notes', 'tm-perm-seen._']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(all, k), '应清除 ' + k);
  }

  // 静态口径：保留 owner 标记 + r72-qa-wiring 断言的 tm-perm-seen. 字样。
  assert.match(authnSrc, /tm-perm-seen\./);
  assert.match(authnSrc, /tm-onboarded\.<owner>/);
  assert.match(authnSrc, /tm-perm-seen\.<owner>/);
});

// ── 4. user-login.html onLoginSuccess 切号清理（真实函数） ─────────────────────────────────
test('user-login.html onLoginSuccess：切号保留旧账号 tm-onboarded/tm-perm-seen，仍清旧账号数据缓存并更新 tm-owner', () => {
  const loginSrc = readSource('public/user-login.html');
  const fn = fnSource(loginSrc, 'onLoginSuccess');
  const storage = makeStorage(baseMarkerSeed());
  const location = { search: '', origin: 'https://fixture.test', href: 'https://fixture.test/user-login.html' };
  const nodes = {};
  const node = (id) => (nodes[id] || (nodes[id] = { textContent: '', innerHTML: '', classList: { add() {}, remove() {} } }));
  const ctx = vm.createContext({
    localStorage: storage, location, URL, URLSearchParams, setTimeout() {}, console, Promise, Date,
    state: { failCount: 1, succeeded: false },
    document: { body: { classList: { remove() {} } }, querySelectorAll: () => [] },
    $: node,
    setGaze: () => {}, successWelcome: () => '欢迎回来',
    orbWrap: { classList: { add() {} } }, orbCelebrate: (cb) => { if (typeof cb === 'function') cb(); },
  });
  vm.runInContext(fn, ctx);
  ctx.onLoginSuccess({ ownerId: 'owner-b' });
  const all = storage.dump();

  assert.equal(all['tm-owner'], 'owner-b', 'tm-owner 应切到新账号');
  for (const k of ['tm-onboarded.owner-a', 'tm-perm-seen.owner-a', 'tm-onboarded.owner-b', 'tm-perm-seen.owner-b',
    'tomorrow.v1.owner-b', 'tomorrow.owner.owner-b.notes', 'unrelated.key']) {
    assert.ok(Object.prototype.hasOwnProperty.call(all, k), '切号不应清除 ' + k);
  }
  assert.equal(all['tm-onboarded.owner-a'], '1');
  assert.equal(all['tm-perm-seen.owner-a'], '1');
  for (const k of ['tomorrow.v1.owner-a', 'tm-layout-adopted.owner-a', 'tm-brief-len.owner-a',
    'tm-layout-adopted', 'tm-brief-len', 'tm-push-guide', 'tm-task-view', 'tm-nomem', 'tm-tips-seen', 'tm-tf-done',
    'tck.autogen.owner-a.1', 'tck.autogen.owner-a.2', 'tomorrow.owner.owner-a.notes', 'tm-perm-seen._']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(all, k), '切号应清除 ' + k);
  }
  assert.match(loginSrc, /tm-perm-seen\./);
  assert.match(loginSrc, /tm-onboarded\.<owner>/);
  assert.match(loginSrc, /tm-perm-seen\.<owner>/);
});

// ── 5. tomorrow-chat.js logoutRow 退出 IIFE（真实执行） ─────────────────────────────────────
test('tomorrow-chat.js logoutRow：退出保留本账号 tm-onboarded/tm-perm-seen，仍清本机数据缓存并回登录页', async () => {
  const chat = readSource('public/js/tomorrow-chat.js');
  const logoutSrc = extractIife(chat, '退出登录（2026-12-03');
  const storage = makeStorage(baseMarkerSeed());
  const location = { href: 'https://fixture.test/tomorrow.html' };
  let clickHandler = null;
  const logoutRow = { disabled: false, addEventListener(type, fn) { if (type === 'click') clickHandler = fn; } };
  const document = { getElementById: (id) => (id === 'logoutRow' ? logoutRow : null) };
  const ctx = vm.createContext({
    console, Promise, Date, localStorage: storage, location, document,
    $: (sel) => (sel === '#logoutRow' ? logoutRow : null),
    fetch: () => Promise.resolve({ status: 401 }), // 服务端已无会话：视为退出成功
    showToast: () => {}, setTimeout, clearTimeout,
  });
  vm.runInContext(logoutSrc, ctx);
  assert.equal(typeof clickHandler, 'function', 'logoutRow 应绑定 click');
  clickHandler();
  await waitFor(() => location.href === '/user-login.html', '退出后应回登录页');
  const all = storage.dump();

  for (const k of ['tm-onboarded.owner-a', 'tm-perm-seen.owner-a', 'tm-onboarded.owner-b', 'tm-perm-seen.owner-b',
    'tomorrow.v1.owner-b', 'tomorrow.owner.owner-b.notes', 'unrelated.key']) {
    assert.ok(Object.prototype.hasOwnProperty.call(all, k), '退出不应清除 ' + k);
  }
  assert.equal(all['tm-onboarded.owner-a'], '1');
  assert.equal(all['tm-perm-seen.owner-a'], '1');
  for (const k of ['tm-owner', 'tomorrow.v1.owner-a', 'tm-layout-adopted', 'tm-layout-adopted.owner-a',
    'tm-brief-len', 'tm-brief-len.owner-a', 'tm-push-guide', 'tm-task-view', 'tm-nomem', 'tm-tips-seen', 'tm-tf-done',
    'tck.autogen.owner-a.1', 'tck.autogen.legacy', 'tomorrow.owner.owner-a.notes', 'tm-perm-seen._', 'tm-onboarded._']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(all, k), '退出应清除 ' + k);
  }
});

// ── 6. boot 启动门：真实 obBootGate + obApplyServerDone + 真实 boot 块 ───────────────────────
async function runBoot(opts = {}) {
  const {
    seed = {},
    S: initialS = {},
    settingsResult = { ok: true, status: 200, data: { object: 'settings', onboardingDone: true } },
    navigatorOnline = true,
    fromTaskLink = false,
    fromNotifLink = false,
    initialHidden = true,
    apiOffline = false,
    settle = true,
  } = opts;
  const trace = [];
  const apiCalls = [];
  const obStartCalls = [];
  const saveCalls = [];
  const storage = makeStorage(seed);
  const S = Object.assign({}, initialS);
  if (!S.context || typeof S.context !== 'object') S.context = {};
  const onboarding = {
    _hidden: initialHidden,
    get hidden() { return this._hidden; },
    set hidden(v) { this._hidden = !!v; trace.push(v ? 'onboarding:hidden' : 'onboarding:shown'); },
  };
  const ctxObj = {
    console, Promise, Date, setTimeout, clearTimeout,
    S, localStorage: storage, TM_OWNER: 'owner-a', onboarding,
    obDone: false, obPermOnly: false, STATUS_IDLE: 'idle',
    setAvatarState: () => {}, setStatus: () => {},
    goTab: () => {}, scrollDrawer: () => {}, renderToday: () => {}, renderDims: () => {},
    obStart: (force) => { obStartCalls.push(!!force); trace.push('obStart:' + (force ? 'force' : 'normal')); },
    openReturnTab: () => { trace.push('openReturnTab'); },
    save: () => { saveCalls.push(JSON.parse(JSON.stringify(S))); },
    obPermCtx: () => {
      if (!S.context || typeof S.context !== 'object') S.context = {};
      if (!S.context.permissions || typeof S.context.permissions !== 'object') S.context.permissions = {};
      return S.context;
    },
    obPermSeen: () => {
      try { if (storage.getItem('tm-perm-seen.' + (ctxObj.TM_OWNER || '_')) === '1') return true; } catch { /* ignore */ }
      return !!(S.context && S.context.permissionsSeenAt);
    },
    apiOn: () => !apiOffline,
    navigator: { onLine: navigatorOnline },
    fromTaskLink, fromNotifLink,
    apiSend: (method, path) => {
      apiCalls.push(method + ' ' + path);
      trace.push('apiSend:' + method + ' ' + path);
      return typeof settingsResult === 'function' ? settingsResult() : Promise.resolve(settingsResult);
    },
    showToast: () => {},
    TomorrowAPI: { syncSettings: () => Promise.resolve({ ok: true }) },
  };
  ctxObj.window = ctxObj;
  const ctx = vm.createContext(ctxObj);
  const begin = chat.indexOf('/* task-130 boot gate BEGIN */');
  const end = chat.indexOf('/* task-130 boot gate END */', begin);
  assert.ok(begin >= 0 && end > begin, 'boot 块标记缺失');
  const bootBlock = chat.slice(begin, end);
  assert.ok(bootBlock.includes('obBootGate({'), 'boot 块应通过 obBootGate 决策');
  vm.runInContext([fnSource(chat, 'obBootGate'), fnSource(chat, 'obApplyServerDone'), bootBlock].join('\n'), ctx);
  if (!settle) { await tick(); return { trace, apiCalls, obStartCalls, saveCalls, onboarding, storage, S, ctx }; }
  await waitFor(() => trace.includes('openReturnTab') || trace.some((x) => x.startsWith('obStart:')), 'boot 应作出分支决定');
  await tick();
  return { trace, apiCalls, obStartCalls, saveCalls, onboarding, storage, S, ctx };
}

test('boot：本地未完成+在线+server onboardingDone=true → 先隐藏引导并 GET settings，写本地两标记+S.onboarded，跳过完整/权限引导', async () => {
  const r = await runBoot({ seed: {}, S: { onboarded: false }, settingsResult: { ok: true, status: 200, data: { object: 'settings', onboardingDone: true } } });
  assert.deepEqual(r.apiCalls, ['GET /api/tomorrow/settings']);
  assert.deepEqual(r.obStartCalls, [], 'server true 时不得启动完整三步或权限补看');
  assert.equal(r.onboarding.hidden, true);
  assert.ok(r.trace.includes('openReturnTab'), '按已引导用户走原返回页逻辑');
  assert.ok(r.trace.indexOf('onboarding:hidden') >= 0 && r.trace.indexOf('onboarding:hidden') < r.trace.indexOf('apiSend:GET /api/tomorrow/settings'), '请求返回前先隐藏引导，避免已引导账号看到一闪的引导');
  assert.equal(r.storage.getItem('tm-onboarded.owner-a'), '1', '应写本地 tm-onboarded.<owner>');
  assert.equal(r.storage.getItem('tm-perm-seen.owner-a'), '1', '应写本地 tm-perm-seen.<owner>');
  assert.equal(r.S.onboarded, true, '应写 S.onboarded');
  assert.ok(r.S.context.permissionsSeenAt, '权限已看过时间补齐');
  assert.ok(r.saveCalls.length >= 1 && r.saveCalls[r.saveCalls.length - 1].onboarded === true, '应 save 本地状态');

  // 写回本地后，同 origin 下次启动：本地已完成+权限已看 → 不再请求 settings、不启动引导。
  const next = await runBoot({ seed: r.storage.dump(), S: { onboarded: true }, settingsResult: { ok: true, status: 200, data: { object: 'settings', onboardingDone: false } } });
  assert.deepEqual(next.apiCalls, [], '本地标记已写后下次启动不再请求 settings');
  assert.deepEqual(next.obStartCalls, []);
  assert.equal(next.onboarding.hidden, true);
  assert.ok(next.trace.includes('openReturnTab'));
});

test('boot：server false/null/不可读 → 回退本地完整引导且只启动一次、不写标记；本地已完成未看权限→permOnly；深链/离线不请求、不误弹', async () => {
  const fallbackCases = [
    ['server false', { ok: true, status: 200, data: { object: 'settings', onboardingDone: false } }],
    ['server null', { ok: true, status: 200, data: { object: 'settings', onboardingDone: null } }],
    ['server 503', { ok: false, status: 503, data: { code: 'demo.storage_error' } }],
    ['server network reject', () => Promise.reject(new Error('offline'))],
    ['server sync throw', () => { throw new Error('boom'); }],
  ];
  for (const [label, settingsResult] of fallbackCases) {
    const r = await runBoot({ seed: {}, S: { onboarded: false }, settingsResult });
    assert.deepEqual(r.apiCalls, ['GET /api/tomorrow/settings'], label + ' 应尝试读取 settings');
    assert.deepEqual(r.obStartCalls, [false], label + ' 应回退本地完整三步且只启动一次');
    assert.equal(r.onboarding.hidden, false, label + ' 引导应显示');
    assert.equal(r.storage.getItem('tm-onboarded.owner-a'), null, label + ' 不得写本地完成标记');
    assert.equal(r.storage.getItem('tm-perm-seen.owner-a'), null, label + ' 不得写权限已看标记');
    assert.equal(r.S.onboarded, false);
    assert.ok(!r.trace.includes('openReturnTab'), label + ' 不应走已跳过分支');
    assert.ok(r.trace.indexOf('onboarding:hidden') < r.trace.indexOf('apiSend:GET /api/tomorrow/settings'), label + ' 读取前应先隐藏');
    assert.ok(r.trace.indexOf('apiSend:GET /api/tomorrow/settings') < r.trace.indexOf('obStart:normal'), label + ' 读取结束才启动，不重复启动');
  }

  // 本地已完成但未看首屏权限（老用户补看）：不请求 settings，走一次 permOnly。
  const permOnly = await runBoot({ seed: { 'tm-onboarded.owner-a': '1' }, S: { onboarded: true }, settingsResult: { ok: true, status: 200, data: { object: 'settings', onboardingDone: true } } });
  assert.deepEqual(permOnly.apiCalls, [], '本地已完成不请求 settings');
  assert.deepEqual(permOnly.obStartCalls, [true], '老用户只补看一次首屏授权（obStart(true)）');
  assert.equal(permOnly.onboarding.hidden, false);
  assert.equal(permOnly.ctx.obPermOnly, true);

  // 已完成且已看权限 → 直接跳过，不请求 settings。
  const done = await runBoot({ seed: { 'tm-onboarded.owner-a': '1', 'tm-perm-seen.owner-a': '1' }, S: { onboarded: true }, settingsResult: { ok: true, status: 200, data: { object: 'settings', onboardingDone: false } } });
  assert.deepEqual(done.apiCalls, []);
  assert.deepEqual(done.obStartCalls, []);
  assert.equal(done.onboarding.hidden, true);
  assert.ok(done.trace.includes('openReturnTab'));

  // 深链（通知/任务）本地未完成：不请求、不延迟、不弹引导、不替用户写完成标记。
  for (const flag of [{ fromNotifLink: true }, { fromTaskLink: true }]) {
    const r = await runBoot({ seed: {}, S: { onboarded: false }, ...flag, settingsResult: { ok: true, status: 200, data: { object: 'settings', onboardingDone: true } } });
    assert.deepEqual(r.apiCalls, [], '深链不应等 settings 请求');
    assert.deepEqual(r.obStartCalls, [], '深链不得弹引导/权限补看');
    assert.equal(r.onboarding.hidden, true);
    assert.ok(r.trace.includes('openReturnTab'));
    assert.equal(r.storage.getItem('tm-onboarded.owner-a'), null, '深链不替用户完成引导');
  }

  // 离线（或显式本地模式）：不请求 settings，按原本地逻辑完整引导。
  for (const [label, extra] of [['离线', { navigatorOnline: false }], ['本地模式', { apiOffline: true }]]) {
    const r = await runBoot({ seed: {}, S: { onboarded: false }, settingsResult: { ok: true, status: 200, data: { object: 'settings', onboardingDone: true } }, ...extra });
    assert.deepEqual(r.apiCalls, [], label + ' 不应请求 settings');
    assert.deepEqual(r.obStartCalls, [false], label + ' 按原本地逻辑启动完整引导');
    assert.equal(r.onboarding.hidden, false);
  }
});

test('boot 异步检查：等待 settings 期间先隐藏且不提前启动；返回 true 后只跳过一次、obStart 仍 0 次（不重复启动）', async () => {
  let resolveSettings;
  const pending = new Promise((resolve) => { resolveSettings = resolve; });
  const r = await runBoot({ seed: {}, S: { onboarded: false }, settingsResult: pending, settle: false });
  assert.deepEqual(r.apiCalls, ['GET /api/tomorrow/settings']);
  assert.equal(r.onboarding.hidden, true, '等待期间引导应隐藏');
  assert.deepEqual(r.obStartCalls, [], '等待期间不得提前启动/重复启动');
  resolveSettings({ ok: true, status: 200, data: { object: 'settings', onboardingDone: true } });
  await waitFor(() => r.trace.includes('openReturnTab'), 'settings 返回后应跳过引导');
  await tick();
  assert.deepEqual(r.obStartCalls, [], '返回后仍不启动引导');
  assert.equal(r.trace.filter((x) => x === 'openReturnTab').length, 1, '只跳过一次');
  assert.equal(r.storage.getItem('tm-onboarded.owner-a'), '1');
  assert.equal(r.storage.getItem('tm-perm-seen.owner-a'), '1');
});

test('boot 竞态（交接 20261218 §2.3）：settings 慢返回前用户已重看并完成引导 → 旧结果 false/null/失败都不再弹完整引导、不关正在看的重播', async () => {
  for (const late of [{ ok: true, status: 200, data: { object: 'settings', onboardingDone: false } }, { ok: true, status: 200, data: { object: 'settings', onboardingDone: null } }, 'reject']) {
    let resolveSettings;
    const pending = () => new Promise((resolve, reject) => { resolveSettings = (v) => (v === 'reject' ? reject(new Error('net')) : resolve(v)); });
    const r = await runBoot({ seed: {}, S: { onboarded: false }, settingsResult: pending, settle: false });
    assert.deepEqual(r.obStartCalls, []);
    // 等待期间：用户点「重看引导」并走完 → obDone=true、引导已关
    r.ctx.obDone = true;
    r.onboarding.hidden = true;
    resolveSettings(late);
    await tick(); await tick();
    assert.deepEqual(r.obStartCalls, [], '旧结果不得再次启动完整引导：' + JSON.stringify(late));
    assert.equal(r.onboarding.hidden, true, '引导保持关闭');
  }
  // 等待期间用户正在看重播（引导显示中、尚未完成）→ 服务端返回已完成也不替他关掉
  let resolveSettings2;
  const pending2 = () => new Promise((resolve) => { resolveSettings2 = resolve; });
  const r2 = await runBoot({ seed: {}, S: { onboarded: false }, settingsResult: pending2, settle: false });
  r2.onboarding.hidden = false;
  resolveSettings2({ ok: true, status: 200, data: { object: 'settings', onboardingDone: true } });
  await tick(); await tick();
  assert.equal(r2.onboarding.hidden, false, '正在看的重播不被关掉');
  assert.equal(r2.trace.includes('openReturnTab'), false);
  assert.equal(r2.storage.getItem('tm-onboarded.owner-a'), '1', '服务端已完成的本地标记仍补上');
});

// ── 7. 完成回调：真实执行 obComplete / obPermOnlyFinish → syncSettings({onboardingDone:true}) ──
function makePermOnlyHarness(syncImpl) {
  const trace = [];
  const toasts = [];
  const syncCalls = [];
  const saveCalls = [];
  const storage = makeStorage({ 'tm-onboarded.owner-a': '1' });
  const S = { onboarded: true };
  const onboarding = {
    _hidden: false,
    get hidden() { return this._hidden; },
    set hidden(v) { this._hidden = !!v; trace.push(v ? 'onboarding:hidden' : 'onboarding:shown'); },
  };
  const ctx = vm.createContext({
    console, Promise, Date, setTimeout, clearTimeout,
    S, localStorage: storage, TM_OWNER: 'owner-a', onboarding,
    obDone: false,
    obClearTimers: () => { trace.push('clearTimers'); },
    save: () => { saveCalls.push(JSON.parse(JSON.stringify(S))); },
    setAvatarState: () => {}, setStatus: () => {}, STATUS_IDLE: 'idle',
    openReturnTab: () => { trace.push('openReturnTab'); },
    obGrantedBits: () => [],
    showToast: (m) => { toasts.push(String(m)); },
    TomorrowAPI: { syncSettings: (fields) => { syncCalls.push(JSON.parse(JSON.stringify(fields))); return syncImpl ? syncImpl(fields) : Promise.resolve({ ok: true, status: 200, data: {} }); } },
  });
  vm.runInContext([fnSource(chat, 'obPermCtx'), fnSource(chat, 'obMarkPermSeen'), fnSource(chat, 'obSyncOnboardingDone'), fnSource(chat, 'obPermOnlyFinish')].join('\n'), ctx);
  return { ctx, trace, toasts, syncCalls, saveCalls, storage, S, onboarding };
}

test('obPermOnlyFinish（旧用户补看授权）真实执行：完成即 syncSettings({onboardingDone:true})，本地标记保留；同步失败静默不影响完成', async () => {
  const ok = makePermOnlyHarness();
  ok.ctx.obPermOnlyFinish();
  assert.equal(ok.S.onboarded, true);
  assert.equal(ok.onboarding.hidden, true);
  assert.ok(ok.trace.includes('openReturnTab'));
  assert.ok(ok.storage.getItem('tm-onboarded.owner-a') === '1' && ok.storage.getItem('tm-perm-seen.owner-a') === '1');
  assert.deepEqual(ok.syncCalls, [{ onboardingDone: true }], 'permOnly 完成应调用 syncSettings({onboardingDone:true})');
  assert.ok(ok.saveCalls.length >= 1);

  for (const [label, impl] of [['reject', () => Promise.reject(new Error('offline'))], ['throw', () => { throw new Error('boom'); }]]) {
    const h = makePermOnlyHarness(impl);
    let threw = false;
    try { h.ctx.obPermOnlyFinish(); } catch { threw = true; }
    assert.equal(threw, false, label + ' 同步失败不得影响完成');
    await tick();
    assert.equal(h.S.onboarded, true);
    assert.equal(h.storage.getItem('tm-onboarded.owner-a'), '1');
    assert.equal(h.storage.getItem('tm-perm-seen.owner-a'), '1');
    assert.equal(h.onboarding.hidden, true);
    assert.equal(h.syncCalls.length, 1, label + ' 仍应尝试同步一次');
  }
});

function makeObCompleteHarness(syncImpl) {
  const trace = [];
  const toasts = [];
  const syncCalls = [];
  const saveCalls = [];
  const goTabs = [];
  const storage = makeStorage({});
  const S = {};
  const onboarding = {
    _hidden: false,
    get hidden() { return this._hidden; },
    set hidden(v) { this._hidden = !!v; trace.push(v ? 'onboarding:hidden' : 'onboarding:shown'); },
  };
  function makeNode(tag) {
    return {
      tagName: String(tag || 'div').toUpperCase(), className: '', innerHTML: '', textContent: '', style: {}, children: [], _listeners: {},
      setAttribute() {}, getAttribute() { return null; }, addEventListener() {},
      appendChild(c) { this.children.push(c); return c; }, insertBefore(c) { this.children.push(c); return c; }, remove() {},
    };
  }
  const chips = makeNode('div');
  const chatBody = makeNode('div');
  const document = { createElement: (tag) => makeNode(tag), querySelector: () => null };
  function $(sel, root) {
    if (sel === '.chips') return chips;
    if (sel === '.bubble') { if (!root._bubble) root._bubble = makeNode('div'); return root._bubble; }
    return makeNode('div');
  }
  const windowObj = {};
  const ctxObj = {
    console, Promise, Date, setTimeout, clearTimeout,
    S, localStorage: storage, TM_OWNER: 'owner-a', onboarding, obDone: false,
    chatBody, chips, $, document, window: windowObj,
    obName: '小赵', obIdentity: '上班族', obFocus: '工作上的事', obTryText: '', obTryPile: '',
    obClearTimers: () => { trace.push('clearTimers'); },
    save: () => { saveCalls.push(JSON.parse(JSON.stringify(S))); },
    renderToday: () => { trace.push('renderToday'); },
    renderDims: () => { trace.push('renderDims'); },
    goTab: (name) => { goTabs.push(name); },
    openReturnTab: () => { trace.push('openReturnTab'); },
    scrollDrawer: () => { trace.push('scrollDrawer'); },
    showToast: (m) => { toasts.push(String(m)); },
    attachFeedback: () => {}, tavInner: () => '',
    setAvatarState: () => {}, setStatus: () => {}, STATUS_IDLE: 'idle',
    navigator: { userAgent: 'test', maxTouchPoints: 0, language: 'zh-CN', onLine: true },
    TomorrowAPI: { syncSettings: (fields) => { syncCalls.push(JSON.parse(JSON.stringify(fields))); return syncImpl ? syncImpl(fields) : Promise.resolve({ ok: true, status: 200, data: {} }); } },
  };
  ctxObj.window = windowObj;
  const ctx = vm.createContext(ctxObj);
  vm.runInContext([fnSource(chat, 'obPermCtx'), fnSource(chat, 'obMarkPermSeen'), fnSource(chat, 'obSyncOnboardingDone'), fnSource(chat, 'obComplete')].join('\n'), ctx);
  return { ctx, trace, toasts, syncCalls, saveCalls, storage, S, onboarding, goTabs };
}

test('obComplete（完整引导完成）真实执行：写 tm-onboarded/tm-perm-seen + S.onboarded，并 syncSettings({onboardingDone:true})；同步失败静默', async () => {
  const ok = makeObCompleteHarness();
  ok.ctx.obComplete();
  assert.equal(ok.S.onboarded, true);
  assert.equal(ok.S.name, '小赵');
  assert.equal(ok.onboarding.hidden, true);
  assert.equal(ok.storage.getItem('tm-onboarded.owner-a'), '1');
  assert.equal(ok.storage.getItem('tm-perm-seen.owner-a'), '1');
  assert.deepEqual(ok.syncCalls, [{ onboardingDone: true }], 'obComplete 完成应调用 syncSettings({onboardingDone:true})');
  assert.deepEqual(ok.goTabs, ['chat']);
  assert.ok(ok.saveCalls.length >= 1);
  assert.ok(ok.toasts.length === 1, '完成提示仍正常');

  for (const [label, impl] of [['reject', () => Promise.reject(new Error('offline'))], ['throw', () => { throw new Error('boom'); }]]) {
    const h = makeObCompleteHarness(impl);
    let threw = false;
    try { h.ctx.obComplete(); } catch { threw = true; }
    assert.equal(threw, false, label + ' 同步失败不得影响引导完成');
    await tick();
    assert.equal(h.S.onboarded, true);
    assert.equal(h.onboarding.hidden, true);
    assert.equal(h.storage.getItem('tm-onboarded.owner-a'), '1');
    assert.equal(h.storage.getItem('tm-perm-seen.owner-a'), '1');
    assert.deepEqual(h.goTabs, ['chat'], label + ' 同步失败仍正常进入对话');
    assert.equal(h.syncCalls.length, 1, label + ' 仍应尝试同步一次');
  }
});

// ── 8. task-131：存量老账号按 authn accounts.created_at 自动认定为已完成引导 ──────────────────
test('onboarding 老账号回填 helper/GET：created_at 早于 cutoff 或缺失且无 row → true；新账号/边界/无账号 row/authn disabled 不误判；显式行优先', async () => {
  const cutoff = settingsRoute.ONBOARDING_ACCOUNT_EPOCH_MS;
  assert.equal(cutoff, Date.parse('2026-12-18T17:55:42.000Z'), 'cutoff 必须是 2d6d7515 上线时刻 2026-12-18T17:55:42Z');
  const legacy = await createOwner('legacy-old', cutoff - 86400_000);
  const legacyMissing = await createOwner('legacy-created-null', null);
  const boundary = await createOwner('new-exact-cutoff', cutoff);
  const fresh = await createOwner('new-after-cutoff', cutoff + 60_000);
  const freshB = await createOwner('new-after-cutoff-b', cutoff + 120_000);

  // helper 纯判定
  assert.equal(settingsRoute.onboardingDoneForActor(legacy.ownerId, null), true, '上线前创建 + 无 row → 老用户 true');
  assert.equal(settingsRoute.onboardingDoneForActor(legacyMissing.ownerId, null), true, 'created_at 缺失 + 无 row → 老用户 true');
  assert.equal(settingsRoute.onboardingDoneForActor(boundary.ownerId, null), null, 'created_at == cutoff 不属于早于 → 新账号 null');
  assert.equal(settingsRoute.onboardingDoneForActor(fresh.ownerId, null), null, '上线后注册 + 无 row → null');
  assert.equal(settingsRoute.onboardingDoneForActor('own-no-such-account', null), null, '无账号 row → 不自动跳过');
  assert.equal(settingsRoute.onboardingDoneForActor(legacy.ownerId, false), false, '显式 row false 优先于老账号自动 true');
  assert.equal(settingsRoute.onboardingDoneForActor(legacy.ownerId, true), true);
  assert.equal(settingsRoute.onboardingDoneForActor(fresh.ownerId, true), true);
  assert.equal(settingsRoute.onboardingDoneForActor(fresh.ownerId, false), false);
  const demoEnv = { ...process.env, TOMORROW_AUTHN_ENABLED: '0' };
  assert.equal(settingsRoute.onboardingDoneForActor(legacy.ownerId, null, { env: demoEnv }), null, 'authn disabled 不自动跳过老账号');
  assert.equal(settingsRoute.onboardingDoneForActor('demo-operator', null, { env: demoEnv }), null);

  // 真实 GET /api/tomorrow/settings
  let r = await getSettings(legacy.cookie);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.object, 'settings');
  assert.equal(r.body.onboardingDone, true, '真实 route GET：老账号无 row → true');
  assert.equal(r.body.theme, null);
  assert.deepEqual(r.body.voice, { asr: null, tts: null, read: null }, '旧字段形状兼容');
  r = await getSettings(legacyMissing.cookie);
  assert.equal(r.body.onboardingDone, true, 'created_at 缺失 → true');
  r = await getSettings(boundary.cookie);
  assert.equal(r.body.onboardingDone, null, '恰在 cutoff → null（不早于）');
  r = await getSettings(fresh.cookie);
  assert.equal(r.body.onboardingDone, null, '上线后新账号无 row → null');
  r = await getSettings(freshB.cookie);
  assert.equal(r.body.onboardingDone, null);

  // 旧账号显式 row 优先：仅写 theme 时仍自动 true；显式 false → false；显式 true → true。
  let w = await postSettings(legacy.cookie, { theme: 'dark' });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.equal(w.body.onboardingDone, true, '仅写 theme 时老账号仍自动 true');
  assert.equal(w.body.theme, 'dark');
  w = await postSettings(legacy.cookie, { onboardingDone: false });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.equal(w.body.onboardingDone, false, '旧账号显式 false 行优先于自动 true');
  r = await getSettings(legacy.cookie);
  assert.equal(r.body.onboardingDone, false);
  assert.equal(r.body.theme, 'dark');
  w = await postSettings(legacy.cookie, { onboardingDone: true });
  assert.equal(w.body.onboardingDone, true);

  // 新账号写 true/false 读回为准。
  w = await postSettings(fresh.cookie, { onboardingDone: true });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.equal(w.body.onboardingDone, true);
  r = await getSettings(fresh.cookie);
  assert.equal(r.body.onboardingDone, true);
  w = await postSettings(fresh.cookie, { onboardingDone: false });
  assert.equal(w.body.onboardingDone, false);
  r = await getSettings(fresh.cookie);
  assert.equal(r.body.onboardingDone, false);

  // owner 隔离：fresh 写 true/false 不影响 freshB 仍 null；legacy 写 false 不影响 legacyMissing 仍自动 true。
  r = await getSettings(freshB.cookie);
  assert.equal(r.body.onboardingDone, null);
  r = await getSettings(legacyMissing.cookie);
  assert.equal(r.body.onboardingDone, true);

  // MANAGE_BYPASS=1（管理 CAS 权威）下，无显式行时老账号自动 true / 新账号 null 同样成立。
  const oldBypass = process.env.MANAGE_BYPASS;
  process.env.MANAGE_BYPASS = '1';
  try {
    const mOld = await getSettings(legacyMissing.cookie);
    assert.equal(mOld.status, 200, JSON.stringify(mOld.body));
    assert.equal(mOld.body.onboardingDone, true, 'MANAGE_BYPASS=1 无行老账号也自动 true');
    const mNew = await getSettings(freshB.cookie);
    assert.equal(mNew.status, 200, JSON.stringify(mNew.body));
    assert.equal(mNew.body.onboardingDone, null, 'MANAGE_BYPASS=1 新账号无行仍 null');
  } finally {
    if (oldBypass === undefined) delete process.env.MANAGE_BYPASS;
    else process.env.MANAGE_BYPASS = oldBypass;
  }

  // 注销重建：旧账号软删并释放用户名，重新 provision → 新 ownerId + 新 created_at，无 row → null（重新弹）。
  const oldAcc = await createOwner('recycle-onboarding', cutoff - 5000);
  const oldGet = await getSettings(oldAcc.cookie);
  assert.equal(oldGet.body.onboardingDone, true, '注销前老账号仍自动 true');
  authnStore.withAuthDatabase(process.env, (db) => {
    db.prepare("UPDATE accounts SET status='deleted', username=? WHERE owner_id=?").run('recycle-onboarding-deleted', oldAcc.ownerId);
  });
  const reborn = await createOwner('recycle-onboarding', cutoff + 60_000);
  assert.notEqual(reborn.ownerId, oldAcc.ownerId, '重建后应为新 owner_id');
  const rebornGet = await getSettings(reborn.cookie);
  assert.equal(rebornGet.body.onboardingDone, null, '注销重建的新 owner/created_at → 重新按未完成处理（会弹）');
});

test('onboarding 老账号回填 × boot：真实 GET settings 老账号 true → 跳过并写本地；新账号 null → 照常弹；demo/authn disabled 不自动跳过', async () => {
  const cutoff = settingsRoute.ONBOARDING_ACCOUNT_EPOCH_MS;
  const legacy = await createOwner('boot-legacy', cutoff - 3600_000);
  const fresh = await createOwner('boot-fresh', cutoff + 3600_000);

  // 真实 route GET 响应喂给 boot 的 apiSend（老账号无 row → onboardingDone:true → boot 应跳过并写本地）。
  const bootLegacy = await runBoot({
    seed: {}, S: { onboarded: false },
    settingsResult: () => getSettings(legacy.cookie).then((x) => ({ ok: x.status === 200, status: x.status, data: x.body })),
  });
  assert.deepEqual(bootLegacy.apiCalls, ['GET /api/tomorrow/settings']);
  assert.deepEqual(bootLegacy.obStartCalls, [], '老账号 server true → 跳过完整/权限引导');
  assert.equal(bootLegacy.onboarding.hidden, true);
  assert.equal(bootLegacy.storage.getItem('tm-onboarded.owner-a'), '1', 'boot 按 TM_OWNER 写本地完成标记');
  assert.equal(bootLegacy.storage.getItem('tm-perm-seen.owner-a'), '1');
  assert.equal(bootLegacy.S.onboarded, true);
  assert.ok(bootLegacy.trace.includes('openReturnTab'));

  // 新账号无 row → GET onboardingDone:null → boot 回退原本地完整引导（照常弹）。
  const bootFresh = await runBoot({
    seed: {}, S: { onboarded: false },
    settingsResult: () => getSettings(fresh.cookie).then((x) => ({ ok: x.status === 200, status: x.status, data: x.body })),
  });
  assert.deepEqual(bootFresh.apiCalls, ['GET /api/tomorrow/settings']);
  assert.deepEqual(bootFresh.obStartCalls, [false], '新账号无 row → 回退本地完整引导');
  assert.equal(bootFresh.onboarding.hidden, false);
  assert.equal(bootFresh.storage.getItem('tm-onboarded.owner-a'), null);
  assert.equal(bootFresh.storage.getItem('tm-perm-seen.owner-a'), null);
  assert.equal(bootFresh.S.onboarded, false);

  // demo / authn disabled：真实 route 无 row 返回 null（不自动把 demo 全跳过）；显式写 true 后才 true。
  const oldFlag = process.env.TOMORROW_AUTHN_ENABLED;
  process.env.TOMORROW_AUTHN_ENABLED = '0';
  try {
    const demoToken = p5Auth.issueSession('demo-operator');
    const demoReq = (method, body) => new Request('http://127.0.0.1:3912/api/tomorrow/settings', {
      method,
      headers: { ...(demoToken ? { 'x-p5-session': demoToken } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const callDemo = async (method, body) => {
      const res = method === 'GET' ? await settingsRoute.GET(demoReq(method)) : await settingsRoute.POST(demoReq(method, body));
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const d0 = await callDemo('GET');
    assert.equal(d0.status, 200, JSON.stringify(d0.body));
    assert.equal(d0.body.object, 'settings');
    assert.equal(d0.body.onboardingDone, null, 'demo/authn disabled 无 row → null，不自动当老用户跳过');
    const d1 = await callDemo('POST', { onboardingDone: true });
    assert.equal(d1.status, 200, JSON.stringify(d1.body));
    assert.equal(d1.body.onboardingDone, true);
    const d2 = await callDemo('GET');
    assert.equal(d2.body.onboardingDone, true, 'demo 显式 onboardingDone 行仍正常读写');
  } finally {
    if (oldFlag === undefined) delete process.env.TOMORROW_AUTHN_ENABLED;
    else process.env.TOMORROW_AUTHN_ENABLED = oldFlag;
  }
});
