// 接缝③+①（后端）验收测试：任务内容版本权威 + tasks.create 接收 dueAt（SQLite 后端）。
// 验收口径：
//   ① 任务投影返回 version/updatedAt（get 与 list 一致）；
//   ② 内容变化（name/description/result/checkpoint）→ version+1；普通读取/心跳/status/dueAt 不推进；
//   ③ report 只压制被报版本：v1 被 report 只影响 v1；内容改 v2 后旧 report 不再压制；
//      无 version → unavailable（不用 updatedAt/createdAt 冒充）；
//   ④ tasks.create 接收 dueAt 并可回读；非法值落 null。
// 隔离：临时目录 + SQLite；不读仓内 .data/；不联网；不启动 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-version-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
process.env.MANAGE_BYPASS = '1';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { sqliteStore } = await import('./sqlite.js');
const { createFeedbackStore } = await import('../tomorrow/feedback.js');
const { objectReportFor } = await import('../tomorrow/readModels/reportPolicy.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('①投影：create 后 get/list 返回 version=1 与 updatedAt', () => {
  const created = sqliteStore.tasks.create({ id: 't-proj-1', name: '整理报价', description: 'v1', status: 'queued', taskType: 'plan' });
  assert.equal(created.ok, true);
  const t = sqliteStore.tasks.get('t-proj-1');
  assert.equal(t.version, 1);
  assert.equal(typeof t.updatedAt, 'string');
  const listed = sqliteStore.tasks.list({ limit: 50 }).find((x) => x.id === 't-proj-1');
  assert.equal(listed.version, 1);
  assert.equal(listed.updatedAt, t.updatedAt);
});

test('②版本推进：内容变化 +1；读取/心跳/status/dueAt 不推进；空 result 不推进', () => {
  const id = 't-bump-1';
  sqliteStore.tasks.create({ id, name: '整理报价', description: 'v1 原文', status: 'queued', taskType: 'plan' });
  assert.equal(sqliteStore.tasks.get(id).version, 1);
  sqliteStore.tasks.get(id); // 普通读取
  assert.equal(sqliteStore.tasks.get(id).version, 1, '普通读取不推进版本');
  sqliteStore.tasks.update(id, { dueAt: 1_800_000_000_000 });
  assert.equal(sqliteStore.tasks.get(id).version, 1, 'dueAt 不是内容，不推进版本');
  const claimed = sqliteStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  assert.ok(claimed, '任务应可认领');
  assert.equal(sqliteStore.tasks.get(id).version, 1, '认领（状态迁移）不推进版本');
  assert.equal(sqliteStore.tasks.heartbeat({ taskId: id, leaseToken: claimed.lease_token, now: Date.now() }).ok, true);
  assert.equal(sqliteStore.tasks.get(id).version, 1, '心跳不推进版本');
  sqliteStore.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: '整理报价 v2' }, now: Date.now() });
  assert.equal(sqliteStore.tasks.get(id).version, 2, 'result 内容写入推进版本');
  sqliteStore.tasks.update(id, { status: 'succeeded' });
  assert.equal(sqliteStore.tasks.get(id).version, 2, 'status 不是内容，不推进版本');
  sqliteStore.tasks.update(id, { description: 'v3 内容修订' });
  assert.equal(sqliteStore.tasks.get(id).version, 3, 'description 内容变化推进版本');

  // checkpoint 是内容写入 → 推进；随后空 result 的状态回落不推进
  const cid = 't-bump-2';
  sqliteStore.tasks.create({ id: cid, name: '核对进度', description: 'x', status: 'queued', taskType: 'plan' });
  const c = sqliteStore.tasks.claimQueued({ taskId: cid, now: Date.now() });
  sqliteStore.tasks.checkpoint({ taskId: cid, leaseToken: c.lease_token, data: { step: 'scan' }, now: Date.now() });
  assert.equal(sqliteStore.tasks.get(cid).version, 2, 'checkpoint 内容写入推进版本');
  sqliteStore.tasks.finishRun({ taskId: cid, leaseToken: c.lease_token, status: 'queued', result: null, now: Date.now() });
  assert.equal(sqliteStore.tasks.get(cid).version, 2, '空 result 的状态回落不推进版本');
});

test('③report 只压制被报版本：v1 被 report 只影响 v1；内容改 v2 后旧 report 不再压制', () => {
  const actor = 'report-owner';
  const id = 't-report-1';
  sqliteStore.tasks.create({ id, name: '整理供应商报价', description: 'v1', status: 'succeeded', taskType: 'plan' });
  const fb = createFeedbackStore({ filePath: path.join(dir, 'feedback.json'), now: () => Date.now() });
  const saved = fb.recordFeedback({ feedbackId: 'fb-v1', actor, taskId: id, theme: null, kind: 'rating', rating: 'down', reportTargetVersion: 1 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  let task = sqliteStore.tasks.get(id);
  assert.equal(task.version, 1);
  assert.equal(objectReportFor({ actor, task, feedback: fb }).active, true, 'v1 被 report：命中 v1');
  assert.equal(objectReportFor({ actor, task: { ...task, version: 2 }, feedback: fb }).active, false, 'v1 被 report 只影响 v1，不压制 v2');
  // 内容改 v2：真实存储推进权威版本 → 旧 report 不再压制
  assert.equal(sqliteStore.tasks.update(id, { description: 'v2 内容修订' }).ok, true);
  task = sqliteStore.tasks.get(id);
  assert.equal(task.version, 2);
  assert.equal(objectReportFor({ actor, task, feedback: fb }).active, false, '内容改 v2 后旧 report 不再压制');
  // 换版本重新判定：新版本可再次被 report 命中
  const saved2 = fb.recordFeedback({ feedbackId: 'fb-v2', actor, taskId: id, theme: null, kind: 'rating', rating: 'down', reportTargetVersion: 2 });
  assert.equal(saved2.ok, true);
  assert.equal(objectReportFor({ actor, task, feedback: fb }).active, true, 'v2 的 report 只命中 v2');
  // 无 version → unavailable（不用 updatedAt/createdAt 冒充）
  assert.deepEqual(objectReportFor({ actor, task: { id: 't-no-version', createdAt: '2026-12-01T00:00:00Z' }, feedback: fb }), { active: false, feedbackIds: [], unavailable: true });
});

test('④tasks.create 接收 dueAt 并可由 get/list 回读；非法值落 null；不传不落', () => {
  const due = 1_800_000_000_000;
  const created = sqliteStore.tasks.create({ id: 't-due-1', name: '到点任务', description: 'x', status: 'queued', taskType: 'plan', dueAt: due });
  assert.equal(created.ok, true);
  assert.equal(sqliteStore.tasks.get('t-due-1').dueAt, due, 'create 写入 dueAt 后 get 回读一致');
  const listed = sqliteStore.tasks.list({ limit: 50 }).find((x) => x.id === 't-due-1');
  assert.equal(listed.dueAt, due, 'create 写入 dueAt 后 list 回读一致');
  sqliteStore.tasks.create({ id: 't-due-2', name: '无效到期', description: 'x', status: 'queued', taskType: 'plan', dueAt: 'not-a-number' });
  assert.equal(sqliteStore.tasks.get('t-due-2').dueAt == null, true, '非法 dueAt 不落库');
  sqliteStore.tasks.create({ id: 't-due-3', name: '无到期', description: 'x', status: 'queued', taskType: 'plan' });
  assert.equal(sqliteStore.tasks.get('t-due-3').dueAt == null, true, '不传 dueAt 不落库');
});
