// 9 trace 查询验收（agent-143 写域）：
//   ① store 层 traceByOperation：operationId → receipts → attempts → events 三层流水链（键：receipts.operation_id → receipts.task_id
//     → task_attempts.task_id → task_events.attempt_id）；owner 分区（authn 口径不跨 owner；demo 口径 owner_id IS NULL）。
//   ② 路由层 GET /api/tomorrow/trace?operationId=...：200 流水链 / 404 无回执 / 400 缺参数 / 401 未授权。
//   ③ middleware SCOPED_APIS 含 trace（冻结守卫：读 middleware.js 断言）。
// 隔离：临时目录 + SQLite；不读仓内 .data/；不联网；不启动 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-query-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'trace-query-local-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    const filename = [base + '.js', path.join(base, 'index.js'), base].find((f) => fs.existsSync(f));
    if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
test.after(() => {
  hooks.deregister();
  globalThis.__todaySqlite?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const { sqliteStore } = await import('../store/sqlite.js');
const { issueSession } = await import('../p5/auth.js');
const traceRoute = await import('../../app/api/tomorrow/trace/route.js');

const tasks = sqliteStore.tasks;
const NOW = 1_800_000_000_000;

// 造一条完整流水：task + attempt(2 事件) + 2 receipts（started/succeeded）
function seedChain({ operationId, taskId = 'trace-task-' + operationId, ownerId = null }) {
  const created = tasks.create({ id: taskId, name: '流水任务', description: 'x', status: 'queued', taskType: 'plan', ownerId });
  assert.equal(created.ok, true, JSON.stringify(created));
  const claimed = tasks.claimQueued({ taskId, ownerId, now: NOW });
  assert.ok(claimed, '认领失败 ' + taskId);
  const begun = tasks.beginAttempt({ taskId, attempt: claimed.attempt, workerId: 'trace-test', leaseToken: claimed.lease_token, now: new Date(NOW).toISOString() });
  assert.equal(begun.ok, true);
  tasks.appendEvent({ attemptId: begun.attemptId, kind: 'claimed', title: '认领任务', detail: null, now: new Date(NOW).toISOString() });
  tasks.appendEvent({ attemptId: begun.attemptId, kind: 'started', title: '开始执行', detail: null, now: new Date(NOW).toISOString() });
  tasks.receipts.create({ id: 'rcpt-s-' + operationId, taskId, attempt: claimed.attempt, leaseToken: claimed.lease_token, operationId, status: 'started', createdAt: new Date(NOW).toISOString() });
  const done = tasks.finishRun({ taskId, leaseToken: claimed.lease_token, status: 'succeeded', result: { ok: 1 }, now: NOW });
  assert.equal(done.ok, true);
  tasks.finishAttempt({ attemptId: begun.attemptId, status: 'succeeded', error: null, now: new Date(NOW + 1).toISOString() });
  tasks.receipts.create({ id: 'rcpt-f-' + operationId, taskId, attempt: claimed.attempt, leaseToken: claimed.lease_token, operationId, status: 'succeeded', createdAt: new Date(NOW + 1).toISOString() });
  return { taskId, attemptId: begun.attemptId, attempt: claimed.attempt };
}

test('① store 层：operationId → receipts/attempts/events 三层流水链完整闭合', () => {
  const chain = seedChain({ operationId: 'trace-op-1', taskId: 'trace-task-a' });
  const trace = tasks.traceByOperation('trace-op-1', null);
  assert.ok(trace, '应查到流水');
  assert.equal(trace.object, 'trace');
  assert.equal(trace.operationId, 'trace-op-1');
  assert.deepEqual(trace.taskIds, ['trace-task-a']);
  assert.equal(trace.receipts.length, 2, 'started + succeeded 回执');
  assert.deepEqual(trace.receipts.map((r) => r.status).sort(), ['started', 'succeeded']);
  assert.equal(trace.receipts[0].attempt, chain.attempt);
  assert.equal(trace.attempts.length, 1);
  assert.equal(trace.attempts[0].id, chain.attemptId);
  assert.equal(trace.attempts[0].status, 'succeeded');
  assert.equal(trace.events.length, 2, 'attempt 内事件流');
  assert.deepEqual(trace.events.map((e) => e.kind), ['claimed', 'started']);
  assert.deepEqual(trace.events.map((e) => e.attemptId), [chain.attemptId, chain.attemptId]);

  // 无回执 → null；空/非法 operationId → null
  assert.equal(tasks.traceByOperation('trace-op-missing', null), null);
  assert.equal(tasks.traceByOperation('', null), null);
  assert.equal(tasks.traceByOperation(null, null), null);
});

test('① store 层：owner 分区不跨 owner（authn 口径）与 demo 口径（owner_id IS NULL）', () => {
  seedChain({ operationId: 'trace-op-own', taskId: 'trace-task-b', ownerId: 'owner-b' });
  assert.equal(tasks.traceByOperation('trace-op-own', 'owner-a'), null, 'owner-a 查不到 owner-b 的流水');
  const seen = tasks.traceByOperation('trace-op-own', 'owner-b');
  assert.ok(seen, 'owner-b 可查自己的流水');
  assert.equal(seen.receipts.length, 2);
  assert.equal(tasks.traceByOperation('trace-op-own', null), null, 'demo 口径（owner_id IS NULL）不含 owner-b 的流水');
});

test('② 路由层：GET /api/tomorrow/trace 走 owner 会话鉴权 + 200/404/400/401', async () => {
  seedChain({ operationId: 'trace-http-1', taskId: 'trace-task-http' });
  const headers = { 'x-p5-session': issueSession('demo-operator') };
  const get = (url, hdrs = headers) => traceRoute.GET(new Request(url, { headers: hdrs }));

  const ok = await get('http://localhost/api/tomorrow/trace?operationId=trace-http-1');
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.object, 'trace');
  assert.equal(body.operationId, 'trace-http-1');
  assert.equal(body.receipts.length, 2);
  assert.equal(body.attempts.length, 1);
  assert.equal(body.events.length, 2);

  const missing = await get('http://localhost/api/tomorrow/trace?operationId=trace-http-none');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'trace.not_found');

  const noParam = await get('http://localhost/api/tomorrow/trace');
  assert.equal(noParam.status, 400);
  assert.equal((await noParam.json()).code, 'trace.invalid_operation');

  const unauthorized = await get('http://localhost/api/tomorrow/trace?operationId=trace-http-1', {});
  assert.equal(unauthorized.status, 401);
});

test('③ middleware 冻结守卫：SCOPED_APIS 含 trace', () => {
  const middlewareSrc = fs.readFileSync(path.join(root, 'middleware.js'), 'utf8');
  const scoped = /const SCOPED_APIS = new Set\(\[([\s\S]*?)\]\);/.exec(middlewareSrc);
  assert.ok(scoped, 'SCOPED_APIS 声明存在');
  assert.match(scoped[1], /'trace'/, 'SCOPED_APIS 必须含 trace（authn 模式 404 门禁豁免）');
});
