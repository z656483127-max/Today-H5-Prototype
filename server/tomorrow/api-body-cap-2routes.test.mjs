// ② 第二轮：剩余 2 个裸读请求体端点改用 parseJsonObject 后的契约测试（agent-72）
// 覆盖：proactive/tick（原 request.text() 裸读，允许空体）与 nightly/run（原 request.text() 裸读，允许空体）。
// 口径与 api-body-cap-13routes 一致：超大请求体 413（demo.invalid_input，含无 content-length 流式截停）、
//   非法 JSON 400 demo.invalid_json、非对象体 400 demo.invalid_input、optional 空体仍放行照旧走默认、
//   有效小体不被解析层拦截（业务层自行裁决 now）。
// 另附 ⑥ 验收：GET /api/tomorrow/push/vapid 未配 PUSH_VAPID_PRIVATE → 503 push.unconfigured；
//   配置后 → 200 且 publicKey === deriveVapidPublic(私钥)（「pushService 503 消失」的确定性验证）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-2routes-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  STORE_BACKEND: 'sqlite',
  TOMORROW_AUTHN_ENABLED: '0',
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  GUARDIAN_TOKEN: 'api-body-cap-2routes-guardian',
  P5_SESSION_SECRET: 'synthetic-2routes-secret',
  MANAGE_BYPASS: '0',
});

module.registerHooks({
  resolve(s, c, next) {
    if (s === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules/next/server.js')).href, shortCircuit: true };
    if (s.startsWith('@/')) {
      let p = path.join(ROOT, s.slice(2));
      for (const f of [p + '.js', path.join(p, 'index.js'), p]) if (fs.existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(s, c);
  },
});

const postTick = (await import('../../app/api/tomorrow/proactive/tick/route.js')).POST;
const postRun = (await import('../../app/api/tomorrow/nightly/run/route.js')).POST;
const getVapid = (await import('../../app/api/tomorrow/push/vapid/route.js')).GET;
const { deriveVapidPublic } = await import('@/server/tomorrow/pushService.js');

const base = 'https://fixture.test';
const GUARDIAN = process.env.GUARDIAN_TOKEN;
const LIMIT = 1024 * 1024;
// 既有测试共用的确定性私钥（base64url 32 字节标量）
const VAPID_PRIV = 'stCQxLlu2vCZuER_t1d57e8UF30wVK6LcsZrj0zKRUc';

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function mk(method, url, { body, rawBody } = {}) {
  const hasBody = body !== undefined || rawBody !== undefined;
  return new Request(base + url, {
    method,
    headers: { ...(hasBody ? { 'Content-Type': 'application/json' } : {}), 'x-guardian-token': GUARDIAN },
    body: rawBody !== undefined ? rawBody : (hasBody ? JSON.stringify(body) : undefined),
  });
}

function chunkedRequest(url, { chunks = 40, chunkBytes = 32 * 1024 } = {}) {
  let i = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (i >= chunks) { controller.close(); return; }
      i += 1;
      controller.enqueue(new Uint8Array(chunkBytes));
    },
  });
  return new Request(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-guardian-token': GUARDIAN }, body: stream, duplex: 'half' });
}

// ---------- proactive/tick ----------

test('tick 超大请求体（content-length 声明超限）→ 413 demo.payload_too_large', async () => {
  const res = await postTick(mk('POST', '/api/tomorrow/proactive/tick', { rawBody: JSON.stringify({ pad: 'x'.repeat(LIMIT + 4096) }) }));
  assert.equal(res.status, 413);
  const data = await res.json();
  assert.equal(data.object, 'error');
  assert.equal(data.code, 'demo.payload_too_large');
  assert.match(data.message, /请求体过大/);
});

test('tick 流式体（无 content-length）超限截停 → 413', async () => {
  const res = await postTick(chunkedRequest('/api/tomorrow/proactive/tick'));
  assert.equal(res.status, 413);
  const data = await res.json();
  assert.equal(data.code, 'demo.payload_too_large');
  assert.match(data.message, /请求体过大/);
});

test('tick 非法 JSON → 400 demo.invalid_json', async () => {
  const res = await postTick(mk('POST', '/api/tomorrow/proactive/tick', { rawBody: '{not json' }));
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.code, 'demo.invalid_json');
});

test('tick 非对象 JSON 体（数组）→ 400 demo.invalid_input', async () => {
  const res = await postTick(mk('POST', '/api/tomorrow/proactive/tick', { rawBody: '[1,2]' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'demo.invalid_input');
});

test('tick 空体放行 → 200 默认墙钟（guardian 模式）', async () => {
  const before = Date.now();
  const res = await postTick(mk('POST', '/api/tomorrow/proactive/tick'));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.object, 'proactive-tick');
  assert.equal(data.ok, true);
  assert.equal(data.mode, 'guardian');
  assert.ok(Number.isFinite(data.now) && data.now >= before - 1000 && data.now <= Date.now() + 1000, '空体应走墙钟默认，实际 now=' + data.now);
});

test('tick 合法 {now} 不被解析层拦截 → 200 回显 now', async () => {
  const res = await postTick(mk('POST', '/api/tomorrow/proactive/tick', { body: { now: 123456789 } }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.object, 'proactive-tick');
  assert.equal(data.now, 123456789);
});

// ---------- nightly/run ----------

test('run 超大请求体（content-length 声明超限）→ 413 demo.payload_too_large', async () => {
  const res = await postRun(mk('POST', '/api/tomorrow/nightly/run', { rawBody: JSON.stringify({ pad: 'x'.repeat(LIMIT + 4096) }) }));
  assert.equal(res.status, 413);
  const data = await res.json();
  assert.equal(data.code, 'demo.payload_too_large');
  assert.match(data.message, /请求体过大/);
});

test('run 非法 JSON → 400 demo.invalid_json', async () => {
  const res = await postRun(mk('POST', '/api/tomorrow/nightly/run', { rawBody: 'not-json' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'demo.invalid_json');
});

test('run 非对象 JSON 体（数组）→ 400 demo.invalid_input', async () => {
  const res = await postRun(mk('POST', '/api/tomorrow/nightly/run', { rawBody: '[1]' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'demo.invalid_input');
});

test('run 空体放行 → 200 默认当前时间（guardian 模式，0 订阅 actor 不执行）', async () => {
  const before = Date.now();
  const res = await postRun(mk('POST', '/api/tomorrow/nightly/run'));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.object, 'nightly-run');
  assert.equal(data.actors, 0);
  assert.ok(Number.isFinite(data.now) && data.now >= before - 1000 && data.now <= Date.now() + 1000, '空体应走默认当前时间，实际 now=' + data.now);
});

test('run {now:非数字} → 400 demo.invalid_input（业务层裁决，已过解析层）', async () => {
  const res = await postRun(mk('POST', '/api/tomorrow/nightly/run', { body: { now: 'tomorrow' } }));
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.code, 'demo.invalid_input');
});

test('run 合法 {now} 不被解析层拦截 → 200 回显 now', async () => {
  const res = await postRun(mk('POST', '/api/tomorrow/nightly/run', { body: { now: 123456789 } }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.object, 'nightly-run');
  assert.equal(data.now, 123456789);
});

// ---------- ⑥ VAPID 配置验收：pushService 503 消失 ----------

test('push/vapid：未配 PUSH_VAPID_PRIVATE → 503 push.unconfigured；配置后 → 200 且公钥=deriveVapidPublic(私钥)', async () => {
  const savedPriv = process.env.PUSH_VAPID_PRIVATE;
  const savedPub = process.env.PUSH_VAPID_PUBLIC;
  delete process.env.PUSH_VAPID_PRIVATE;
  delete process.env.PUSH_VAPID_PUBLIC;
  try {
    const unconfigured = getVapid();
    assert.equal(unconfigured.status, 503, '未配置必须 503 fail-closed');
    const unBody = await unconfigured.json();
    assert.equal(unBody.code, 'push.unconfigured');
  } finally {
    if (savedPriv === undefined) delete process.env.PUSH_VAPID_PRIVATE; else process.env.PUSH_VAPID_PRIVATE = savedPriv;
    if (savedPub === undefined) delete process.env.PUSH_VAPID_PUBLIC; else process.env.PUSH_VAPID_PUBLIC = savedPub;
  }
  process.env.PUSH_VAPID_PRIVATE = VAPID_PRIV;
  try {
    const configured = getVapid();
    assert.equal(configured.status, 200, '配置后必须 200（503 消失）');
    const body = await configured.json();
    assert.equal(body.object, 'push-vapid');
    assert.equal(body.configured, true);
    assert.equal(body.publicKey, deriveVapidPublic(VAPID_PRIV), '下发的公钥必须与私钥推导一致');
  } finally {
    if (savedPriv === undefined) delete process.env.PUSH_VAPID_PRIVATE; else process.env.PUSH_VAPID_PRIVATE = savedPriv;
    if (savedPub === undefined) delete process.env.PUSH_VAPID_PUBLIC; else process.env.PUSH_VAPID_PUBLIC = savedPub;
  }
});
