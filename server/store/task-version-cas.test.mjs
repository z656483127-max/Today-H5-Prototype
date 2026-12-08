// 批次A 修复验收（SQLite 后端 + manage 严格版本）：
//   ① create/投影 version=1 + updatedAt；内容变化 +1；读取/心跳/租约/状态/dueAt 不推进；
//   ② 事务内同值写 changed:false 且版本不变；null 按契约清空；未传不改；
//   ③ 陈旧 expectedVersion 即使内容相同仍 409（不能用同值绕过 CAS）；正确 expectedVersion + 同值 → changed:false；
//   ④ manage 只认合法 task.version：缺失 → 409 target_version_unavailable（明确错误码+刷新提示+审计）；
//      旧时间戳不能冒充版本 1；已入队旧操作重放失败后保留操作记录（audit）。
// 隔离：临时目录 + SQLite；不读仓内 data/；不联网；不启动 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-version-cas-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { sqliteStore } = await import('./sqlite.js');
const { createFeedbackStore } = await import('../tomorrow/feedback.js');
const { createManageService } = await import('../tomorrow/application/manage.js');
const NOW = 1_800_000_000_000;
const feedback = createFeedbackStore({ filePath: path.join(dir, 'feedback.json'), now: () => NOW });

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('①SQLite 投影与推进：内容变化才 +1；读取/心跳/租约/状态/dueAt 不推进', () => {
  const id = 's-bump-1';
  assert.deepEqual(sqliteStore.tasks.create({ id, name: '整理报价', description: 'v1', status: 'queued', taskType: 'plan' }), { ok: true, id, created: true });
  const t1 = sqliteStore.tasks.get(id);
  assert.equal(t1.version, 1);
  assert.equal(typeof t1.updatedAt, 'string');
  assert.equal(sqliteStore.tasks.list().find((t) => t.id === id).version, 1);
  assert.equal(sqliteStore.tasks.create({ id, name: '不应覆盖' }).created, false, '重复 create 不覆写');
  assert.equal(sqliteStore.tasks.get(id).name, '整理报价');

  sqliteStore.tasks.update(id, { status: 'running' });
  assert.equal(sqliteStore.tasks.get(id).version, 1, 'status 不推进');
  sqliteStore.tasks.update(id, { dueAt: 1_800_000_000_000 });
  assert.equal(sqliteStore.tasks.get(id).version, 1, 'dueAt 不推进');
  const claimed = sqliteStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  assert.ok(claimed);
  assert.equal(sqliteStore.tasks.get(id).version, 1, '认领（租约迁移）不推进');
  assert.equal(sqliteStore.tasks.heartbeat({ taskId: id, leaseToken: claimed.lease_token, now: Date.now() }).ok, true);
  assert.equal(sqliteStore.tasks.get(id).version, 1, '心跳不推进');
  assert.equal(sqliteStore.tasks.update(id, { name: '整理报价（改名）' }).version, 2, 'name 变化推进');
  assert.equal(sqliteStore.tasks.update(id, { description: 'v2' }).version, 3, 'description 变化推进');
  sqliteStore.tasks.update(id, { disposition: 'done' });
  assert.equal(sqliteStore.tasks.get(id).version, 3, 'disposition 不推进');
  assert.equal(typeof sqliteStore.tasks.get(id).completedAt, 'string');
  sqliteStore.tasks.update(id, { disposition: 'pending' });
  assert.equal(sqliteStore.tasks.get(id).completedAt, undefined, '恢复 pending 清空完成时间');
  assert.equal(sqliteStore.tasks.get(id).version, 3);
  assert.equal(sqliteStore.tasks.update(id, { dueAt: null }).changed, true, 'null 按契约清空');
  assert.equal(sqliteStore.tasks.get(id).dueAt == null, true);
  assert.equal(sqliteStore.tasks.get(id).version, 3);
});

test('②③SQLite 同值写 + CAS：changed:false 版本不变；陈旧 expectedVersion 仍 409；未传不改', () => {
  const id = 's-same-1';
  sqliteStore.tasks.create({ id, name: '整理供应商', description: '原文', status: 'queued', taskType: 'plan' });
  const stamp = sqliteStore.tasks.get(id).updatedAt;
  const same = sqliteStore.tasks.update(id, { name: '整理供应商', description: '原文' });
  assert.deepEqual({ ok: same.ok, changed: same.changed, version: same.version }, { ok: true, changed: false, version: 1 });
  assert.equal(sqliteStore.tasks.get(id).updatedAt, stamp, '同值写不得刷新 updatedAt');
  assert.equal(sqliteStore.tasks.update(id, {}).changed, false, '未传不改');
  assert.equal(sqliteStore.tasks.update(id, { status: 'queued' }).changed, false, '同值 status 不写');
  assert.equal(sqliteStore.tasks.update(id, { description: null }).changed, true, 'null 清空是内容变化');
  assert.equal(sqliteStore.tasks.get(id).version, 2);
  assert.equal(sqliteStore.tasks.update(id, { description: null }).changed, false, '再次 null 为同值');

  const staleSame = sqliteStore.tasks.update(id, { description: null }, null, { expectedVersion: 1 });
  assert.equal(staleSame.ok, false);
  assert.equal(staleSame.code, 'version_conflict');
  assert.equal(staleSame.status, 409);
  assert.equal(staleSame.currentVersion, 2);
  assert.equal(sqliteStore.tasks.get(id).version, 2, '陈旧 CAS 失败不得改写');
  assert.equal(sqliteStore.tasks.update(id, { description: null, expectedVersion: 1 }).code, 'version_conflict', 'patch.expectedVersion 同样受 CAS 约束');
  assert.equal(sqliteStore.tasks.update(id, { description: null }, null, { expectedVersion: 2 }).changed, false, '正确 CAS + 同值 → changed:false');
  assert.equal(sqliteStore.tasks.update(id, { name: null }).code, 'invalid_input', 'name NOT NULL 不得清空');
  assert.equal(sqliteStore.tasks.update(id, { description: 'x' }, null, { expectedVersion: 0 }).code, 'invalid_expected_version');
  const missing = sqliteStore.tasks.update('s-no-such-task', { status: 'failed' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'not_found');
  assert.equal(missing.status, 404);

  // owner 分区 + CAS：不同 owner 看不到/改不到同一 id
  sqliteStore.tasks.create({ id: 's-owner-a', name: 'owner-a 任务', description: 'a', status: 'queued', ownerId: 'owner-a' });
  assert.equal(sqliteStore.tasks.update('s-owner-a', { name: 'x' }, 'owner-b').code, 'not_found');
  assert.equal(sqliteStore.tasks.update('s-owner-a', { name: 'x' }, 'owner-a').ok, true);
});

test('②SQLite 对齐：claimDraft 物化任务基线 1；worker 非空 result → +1', () => {
  sqliteStore.runs.create({ id: 's-run-contract', operationId: 's-op-contract', actor: 'alice', text: '整理合同', payloadHash: 'h', status: 'previewing' });
  const claimedDraft = sqliteStore.runs.claimDraft({ id: 's-run-contract', draftVersion: 0, taskId: 's-plan-contract', queuedTask: { name: '整理合同', description: '整理合同' } });
  assert.equal(claimedDraft.ok, true);
  const materialized = sqliteStore.tasks.get('s-plan-contract');
  assert.equal(materialized.version, 1, 'Run 确认物化的任务必须有 1 号基线');
  assert.equal(typeof materialized.updatedAt, 'string');
  const worker = sqliteStore.tasks.claimQueued({ taskId: 's-plan-contract', now: Date.now() });
  const done = sqliteStore.tasks.finishRun({ taskId: 's-plan-contract', leaseToken: worker.lease_token, status: 'succeeded', result: { title: '整理合同' }, now: Date.now() });
  assert.deepEqual({ ok: done.ok, changed: done.changed, version: done.version }, { ok: true, changed: true, version: 2 });
});

test('②SQLite checkpoint/finishRun：结构化稳定比较；同值不推进；空 result 不推进', () => {
  const id = 's-run-1';
  sqliteStore.tasks.create({ id, name: '核对进度', description: 'x', status: 'queued', taskType: 'plan' });
  const claimed = sqliteStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  assert.ok(claimed);
  const cp1 = sqliteStore.tasks.checkpoint({ taskId: id, leaseToken: claimed.lease_token, data: { step: 'scan', detail: { b: 2, a: 1 } }, now: Date.now() });
  assert.deepEqual({ ok: cp1.ok, changed: cp1.changed, version: cp1.version }, { ok: true, changed: true, version: 2 });
  const cp2 = sqliteStore.tasks.checkpoint({ taskId: id, leaseToken: claimed.lease_token, data: { detail: { a: 1, b: 2 }, step: 'scan' }, now: Date.now() });
  assert.deepEqual({ changed: cp2.changed, version: cp2.version }, { changed: false, version: 2 }, '键序不同但内容同值 → 不推进');
  const cp3 = sqliteStore.tasks.checkpoint({ taskId: id, leaseToken: claimed.lease_token, data: { step: 'scan2' }, now: Date.now() });
  assert.equal(cp3.version, 3);

  const finish1 = sqliteStore.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'queued', result: { error: 'retry', retryable: true }, now: Date.now() });
  assert.deepEqual({ ok: finish1.ok, changed: finish1.changed, version: finish1.version }, { ok: true, changed: true, version: 4 });
  const reclaimed = sqliteStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  const finish2 = sqliteStore.tasks.finishRun({ taskId: id, leaseToken: reclaimed.lease_token, status: 'queued', result: { retryable: true, error: 'retry' }, now: Date.now() });
  assert.deepEqual({ ok: finish2.ok, changed: finish2.changed, version: finish2.version }, { ok: true, changed: false, version: 4 }, '同值 result 不推进');
  const reclaimed2 = sqliteStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  const finish3 = sqliteStore.tasks.finishRun({ taskId: id, leaseToken: reclaimed2.lease_token, status: 'failed', result: null, now: Date.now() });
  assert.deepEqual({ ok: finish3.ok, changed: finish3.changed, version: finish3.version }, { ok: true, changed: false, version: 4 }, '空 result 不推进');
  assert.equal(sqliteStore.tasks.get(id).result, null);
  assert.equal(sqliteStore.tasks.get(id).status, 'failed', '状态迁移仍必须真实落库');

  const noLease = sqliteStore.tasks.checkpoint({ taskId: id, leaseToken: 'bogus', data: { step: 'x' }, now: Date.now() });
  assert.equal(noLease.ok, false, '租约不符不写');
});

test('④manage：缺失合法 version → 409 target_version_unavailable；旧时间戳不冒充 1；跳过失败不排队', () => {
  const actor = 'strict-version-owner';
  const taskMap = new Map();
  const noVersion = { id: 'task-no-version', name: '旧任务', description: 'x', status: 'succeeded', updatedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z' };
  taskMap.set(noVersion.id, noVersion);
  const api = createManageService({
    feedback: () => feedback,
    ownerStore: () => ({ managementPreferences: sqliteStore.managementPreferences, tasks: { get: (id) => taskMap.get(id) || null } }),
    project: () => ({ ok: true }),
    env: { MANAGE_BYPASS: '1' },
    now: () => NOW,
  });
  const missing = api.write(actor, { action: 'useful', operationId: 'no-version-op', targetType: 'task', targetId: noVersion.id, targetVersion: noVersion.createdAt });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 409);
  assert.equal(missing.code, 'target_version_unavailable', '缺失版本必须给出明确错误码');
  assert.equal(missing.refreshRequired, true, '必须提示刷新后重新确认');
  assert.equal(missing.audit?.operationId, 'no-version-op', '响应保留审计上下文');
  assert.equal(typeof missing.audit?.digest, 'string');
  assert.deepEqual(api.read(actor).operations, [], '缺失版本不得进入队列（不伪造成功/审计操作）');

  // 合法 version=1，但客户端拿旧时间戳当版本 → 冲突，不偷换成 1
  const versioned = { id: 'task-versioned', name: '正式任务', description: 'x', status: 'succeeded', version: 1 };
  taskMap.set(versioned.id, versioned);
  const timestampAsVersion = api.write(actor, { action: 'useful', operationId: 'timestamp-op', targetType: 'task', targetId: versioned.id, targetVersion: '2026-01-01T00:00:00.000Z' });
  assert.equal(timestampAsVersion.status, 409);
  assert.equal(timestampAsVersion.code, 'version_conflict');
  assert.equal(timestampAsVersion.currentVersion, 1);
  assert.equal(timestampAsVersion.refreshRequired, true);
  assert.equal(api.read(actor).operations.some((op) => op.operationId === 'timestamp-op'), false, '时间戳不得当版本入队');

  const queued = api.write(actor, { action: 'useful', operationId: 'valid-op', targetType: 'task', targetId: versioned.id, targetVersion: 1 });
  assert.equal(queued.status, 202, JSON.stringify(queued));
  assert.equal(api.read(actor).operations.find((op) => op.operationId === 'valid-op').status, 'queued');
});

test('④manage process：已入队旧操作在执行前重验；失败码写入操作状态（保留审计记录）', () => {
  const actor = 'strict-process-owner';
  const taskMap = new Map();
  const task = { id: 'task-replay', name: '重放任务', description: 'x', status: 'succeeded', version: 1 };
  taskMap.set(task.id, task);
  const api = createManageService({
    feedback: () => feedback,
    ownerStore: () => ({ managementPreferences: sqliteStore.managementPreferences, tasks: { get: (id) => taskMap.get(id) || null } }),
    project: () => ({ ok: true }),
    env: { MANAGE_BYPASS: '1' },
    now: () => NOW,
  });
  // 目标版本漂移：入队时 v1，执行前变 v2 → version_conflict 且操作记录保留
  assert.equal(api.write(actor, { action: 'report', operationId: 'drift-op', targetType: 'task', targetId: task.id, targetVersion: 1 }).status, 202);
  task.version = 2;
  assert.equal(api.process(actor, 'drift-op').ok, true);
  const drift = api.read(actor).operations.find((op) => op.operationId === 'drift-op');
  assert.equal(drift.status, 'version_conflict', '目标漂移必须显式冲突，不按旧版本应用');
  assert.equal(drift.input.targetVersion, 1, '审计记录保留原操作输入（旧版本号原样）');
  assert.equal(feedback.listFeedback({ actor, taskId: task.id }).length, 0, '冲突不得落反馈');

  // 执行前版本消失（旧库未迁移场景）：target_version_unavailable 同样写入操作状态，保留审计
  task.version = 1;
  assert.equal(api.write(actor, { action: 'report', operationId: 'vanish-op', targetType: 'task', targetId: task.id, targetVersion: 1 }).status, 202);
  delete task.version; task.updatedAt = '2026-01-01T00:00:00.000Z'; task.createdAt = '2026-01-01T00:00:00.000Z';
  assert.equal(api.process(actor, 'vanish-op').ok, true);
  const vanish = api.read(actor).operations.find((op) => op.operationId === 'vanish-op');
  assert.equal(vanish.status, 'target_version_unavailable', '失败码写入操作状态（审计记录）');
  assert.equal(vanish.input.targetVersion, 1);
  assert.equal(feedback.listFeedback({ actor, taskId: task.id }).length, 0, '缺失版本不得落反馈');
});
