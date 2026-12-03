// judgment-fix-nightly-run.test.mjs —— P0 修复验证：C3 夜间重建生产接线
// 修复内容：
//   ① 新增 POST /api/tomorrow/nightly/run（x-guardian-token fail-closed）→ 对每个订阅 actor 真执行
//     scheduleNightlyReflection（刷新/压缩/过期 + 运行回执写 memory.json）并返回产物摘要；
//   ② POST /api/tomorrow/nightly/rebuild 仍是只读计划（现状，不自动改记忆）；
//   ③ middleware.js internalGuardian 放行 nightly/run（只加路径，不改保护规则）；
//   ④ server.js 凌晨 3 点调度改触发 /run（night 反思窗口内）。
// 本文件只读写临时目录，不碰仓库 data/。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jfix-nightly-run-'));
const MEMORY_PATH = path.join(dir, 'memory.json');
const RUNS_PATH = path.join(dir, 'nightly-runs.json');
const PUSH_PATH = path.join(dir, 'push-subscriptions.json');

process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_MEMORY_PATH = MEMORY_PATH;
process.env.TOMORROW_NIGHTLY_RUNS_PATH = RUNS_PATH;
process.env.PUSH_SUBSCRIPTIONS_PATH = PUSH_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.GUARDIAN_TOKEN = 'judgment-fix-guardian-token';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            return { url: pathToFileURL(cand).href, shortCircuit: true };
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

// ---------------- 时间夹具（本地时间分量构造，不依赖运行机器时区） ----------------
const DAY = 24 * 3600 * 1000;
const atLocal = (year, month, day, hh, mm = 0) => new Date(year, month - 1, day, hh, mm, 0, 0).getTime();
const NIGHT_NOW = atLocal(2026, 4, 6, 23, 30); // night（22:00–05:59）
const AFTERNOON_NOW = atLocal(2026, 4, 7, 12, 0); // 12:00 不属于任何反思窗口
const weakAt = (now) => ({ decay: Math.log(2), lastRefreshedAt: now - 2 * DAY });

// ---------------- 夹具：订阅者 + 记忆事实（临时目录，不写仓库 data/） ----------------
const { createMemoryStore } = await import('./memory.js');
const OWNER = 'run-owner';
const OTHER = 'run-other';
const GHOST = 'run-ghost';
fs.writeFileSync(PUSH_PATH, JSON.stringify({ version: 1, subs: [{ actor: OWNER }, { actor: OTHER }] }));
{
  const store = createMemoryStore({ filePath: MEMORY_PATH, now: () => NIGHT_NOW });
  for (const [actor, text] of [[OWNER, 'owner 的弱记忆'], [OTHER, 'other 的弱记忆'], [GHOST, 'ghost 的弱记忆（未订阅）']]) {
    const saved = store.save(actor, { text, scope: 'global', ...weakAt(NIGHT_NOW) });
    assert.equal(saved.ok, true, '夹具：seed 保存失败 ' + actor);
  }
}
const WEAK_IDS = {};
{
  const state = JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
  for (const fact of state.facts) WEAK_IDS[fact.actor] = fact.factId;
}

const { POST: postRun } = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'nightly', 'run', 'route.js')).href);
const { POST: postRebuild } = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'nightly', 'rebuild', 'route.js')).href);
const { middleware } = await import(pathToFileURL(path.join(ROOT, 'middleware.js')).href);
const { NextRequest } = await import('next/server');

const readState = () => JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
const memoryBytes = () => fs.readFileSync(MEMORY_PATH);
const actorFacts = (actor) => readState().facts.filter((fact) => fact && fact.actor === actor);
const call = (body) => postRun(new Request('http://local/api/tomorrow/nightly/run', {
  method: 'POST',
  headers: { 'x-guardian-token': process.env.GUARDIAN_TOKEN, 'content-type': 'application/json' },
  body: JSON.stringify(body),
}));
const preview = (value) => {
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : (text.length > 400 ? text.slice(0, 400) + '…' : text);
};

// =====================================================================================
// ① 鉴权 fail-closed（未配 token / 不匹配 → 403，不写盘）
// =====================================================================================
test('run 端点鉴权 fail-closed：未配 GUARDIAN_TOKEN 或不匹配 → 403，不写盘', async () => {
  const before = memoryBytes();
  const saved = process.env.GUARDIAN_TOKEN;
  delete process.env.GUARDIAN_TOKEN;
  try {
    const r = await postRun(new Request('http://local/api/tomorrow/nightly/run', {
      method: 'POST', headers: { 'x-guardian-token': 'x' },
    }));
    assert.equal(r.status, 403, '未配 token 必须 403');
    const payload = await r.json();
    assert.equal(payload.object, 'error');
    assert.equal(payload.code, 'demo.forbidden');
  } finally {
    process.env.GUARDIAN_TOKEN = saved;
  }
  const bad = await postRun(new Request('http://local/api/tomorrow/nightly/run', {
    method: 'POST', headers: { 'x-guardian-token': 'wrong-token' },
  }));
  assert.equal(bad.status, 403, 'token 不匹配必须 403');
  assert.ok(memoryBytes().equals(before), '鉴权失败不得写盘');
});

// =====================================================================================
// ② 真执行：night 窗口 → 写盘 + 产物摘要 + 可读回 + actor 隔离
// =====================================================================================
test('run 端点真执行：night 窗口触发 → 产物写 memory.json 可读回，返回产物摘要，未订阅 actor 不动', async () => {
  const beforeBytes = memoryBytes();
  const res = await call({ now: NIGHT_NOW });
  assert.equal(res.status, 200, '窗口内 run 必须 200，实际=' + res.status);
  const payload = await res.json();
  assert.equal(payload.object, 'nightly-run');
  assert.equal(payload.actors, 2, '只执行订阅列表里的 actor，实际=' + preview(payload.actors));
  assert.equal(payload.now, NIGHT_NOW);

  const ownerRow = payload.results.find((row) => row.actor === OWNER);
  assert.ok(ownerRow, '必须包含 owner 结果行，实际=' + preview(payload.results));
  assert.equal(ownerRow.ok, true, 'owner 窗口内必须执行成功，实际=' + preview(ownerRow));
  assert.equal(ownerRow.window, 'night');
  assert.equal(ownerRow.duplicate, false);
  assert.equal(ownerRow.summary.builtCount, 1);
  assert.deepEqual(ownerRow.summary.built, [WEAK_IDS[OWNER]]);
  assert.equal(typeof ownerRow.run.id, 'string');
  assert.equal(typeof ownerRow.run.rollbackToken, 'string');
  assert.ok(ownerRow.run.rollbackToken.length > 0);

  const otherRow = payload.results.find((row) => row.actor === OTHER);
  assert.equal(otherRow.ok, true);
  assert.equal(otherRow.summary.builtCount, 1);

  // 产物可读回：owner 弱记忆被刷新（lastRefreshedAt=now、version+1），文本不变
  const got = createMemoryStore({ filePath: MEMORY_PATH }).get(OWNER, WEAK_IDS[OWNER]);
  assert.equal(got.ok, true, 'run 产物必须可读回');
  assert.equal(got.fact.lastRefreshedAt, NIGHT_NOW);
  assert.equal(got.fact.text, 'owner 的弱记忆');
  assert.equal(got.fact.version, 2, '首次重建 version 恰好 +1，实际=' + got.fact.version);

  // 未订阅 actor（ghost）不得被触碰
  assert.equal(payload.results.some((row) => row.actor === GHOST), false, '未订阅 actor 不得进入执行列表');
  const ghost = createMemoryStore({ filePath: MEMORY_PATH }).get(GHOST, WEAK_IDS[GHOST]);
  assert.equal(ghost.fact.version, 1, '未订阅 actor 事实不得被改写');
  assert.equal(ghost.fact.lastRefreshedAt, NIGHT_NOW - 2 * DAY);

  // 运行回执写盘（真实执行，不是只读计划）
  const state = readState();
  assert.ok(Array.isArray(state.nightlyRuns) && state.nightlyRuns.length >= 2, '必须写运行回执');
  assert.ok(memoryBytes().length !== beforeBytes.length || !memoryBytes().equals(beforeBytes), '必须真实写盘');
});

// =====================================================================================
// ③ 幂等：同 now 重复触发 → duplicate、built 空、不再叠加
// =====================================================================================
test('run 端点幂等：同 now 重复触发 → duplicate:true 且不重复叠加', async () => {
  const before = memoryBytes();
  const first = await call({ now: NIGHT_NOW });
  const firstPayload = await first.json();
  const firstOwner = firstPayload.results.find((row) => row.actor === OWNER);
  assert.equal(firstOwner.duplicate, true, '同 now 重复必须显式 duplicate');
  assert.equal(firstOwner.summary.builtCount, 0, '重复触发不得再叠加产物');
  assert.equal(firstOwner.ok, true);
  assert.ok(memoryBytes().equals(before), '重复触发不得改写记忆文件');
  // 回执数不再增长
  const receipts = (readState().nightlyRuns || []).filter((row) => row.actor === OWNER).length;
  const second = await call({ now: NIGHT_NOW });
  await second.json();
  const receiptsAfter = (readState().nightlyRuns || []).filter((row) => row.actor === OWNER).length;
  assert.equal(receiptsAfter, receipts, '重复触发不得新增运行回执');
});

// =====================================================================================
// ④ 窗口外：显式 out_of_window，不写盘（fail-closed）
// =====================================================================================
test('run 端点窗口外：now=12:00 → 每 actor 显式 nightly.out_of_window，不写盘', async () => {
  const before = memoryBytes();
  const res = await call({ now: AFTERNOON_NOW });
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.results.length, 2);
  for (const row of payload.results) {
    assert.equal(row.ok, false, '窗口外必须显式失败，实际=' + preview(row));
    assert.equal(row.code, 'nightly.out_of_window');
    assert.equal(typeof row.message, 'string');
    assert.ok(row.message.length > 0);
  }
  assert.ok(memoryBytes().equals(before), '窗口外不得写盘');
});

// =====================================================================================
// ⑤ rebuild 端点仍是只读计划（现状）
// =====================================================================================
test('rebuild 端点仍是只读计划：不自动改记忆（现状口径）', async () => {
  const before = memoryBytes();
  const res = await postRebuild(new Request('http://local/api/tomorrow/nightly/rebuild', {
    method: 'POST', headers: { 'x-guardian-token': process.env.GUARDIAN_TOKEN },
  }));
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.object, 'nightly-rebuild');
  assert.equal(payload.actors, 2);
  for (const item of payload.results) {
    assert.ok(item.counts && typeof item.summary === 'string', '只读计划必须返回 counts/summary');
  }
  assert.ok(memoryBytes().equals(before), 'rebuild 不得改写记忆文件');
  const denied = await postRebuild(new Request('http://local/api/tomorrow/nightly/rebuild', { method: 'POST' }));
  assert.equal(denied.status, 403, 'rebuild 无 token 仍必须 403');
});

// =====================================================================================
// ⑥ middleware 放行 nightly/run（只加路径，不改保护规则）
// =====================================================================================
test('middleware internalGuardian 放行 nightly/run：正确 token → next；缺 token → 403；GET 不属 guardian 通道', async () => {
  const ok = await middleware(new NextRequest('http://localhost/api/tomorrow/nightly/run', {
    method: 'POST', headers: { 'x-guardian-token': process.env.GUARDIAN_TOKEN },
  }));
  assert.equal(ok.headers.get('x-middleware-next'), '1', '正确 token 必须放行到路由');
  const denied = await middleware(new NextRequest('http://localhost/api/tomorrow/nightly/run', { method: 'POST' }));
  assert.equal(denied.status, 403, '缺 token 必须 403');
  const get = await middleware(new NextRequest('http://localhost/api/tomorrow/nightly/run', { method: 'GET' }));
  assert.notEqual(get.status, 403, 'GET 不属于 guardian 通道（与 rebuild 同口径）');
});

// =====================================================================================
// ⑦ 非法请求体：now 非数字 / 非法 JSON → 400（fail-closed，不执行）
// =====================================================================================
test('run 端点非法请求体：now 非数字或非法 JSON → 400，不执行', async () => {
  const before = memoryBytes();
  const badNow = await postRun(new Request('http://local/api/tomorrow/nightly/run', {
    method: 'POST',
    headers: { 'x-guardian-token': process.env.GUARDIAN_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ now: 'tomorrow' }),
  }));
  assert.equal(badNow.status, 400);
  const payload = await badNow.json();
  assert.equal(payload.object, 'error');
  assert.equal(payload.code, 'demo.invalid_input');

  const badJson = await postRun(new Request('http://local/api/tomorrow/nightly/run', {
    method: 'POST',
    headers: { 'x-guardian-token': process.env.GUARDIAN_TOKEN, 'content-type': 'application/json' },
    body: 'not-json',
  }));
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).code, 'demo.invalid_json');
  assert.ok(memoryBytes().equals(before), '非法请求体不得写盘');
});
