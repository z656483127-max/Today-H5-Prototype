// Task C（lead）：反馈存储可靠性 + 对象归属负例（Codex 复审 P1 修复验证，隔离数据）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stor-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { createFeedbackStore, inspectStateFile, loadState, STATE_VERSION } = await import('./feedback.js');
const { acceptRun, confirmRun, cancelRun, readbackRun } = await import('./runService.js');

// ===== 反馈存储可靠性 =====
test('存储：缺文件=正常空态，写入成功且原子替换（无 .tmp/.lock 残留）', () => {
  const fp = path.join(dir, 'state-missing.json');
  assert.deepEqual(inspectStateFile(fp), { ok: true, degraded: false, feedbacks: 0, taskStates: 0 });
  const fb = createFeedbackStore({ filePath: fp });
  const r = fb.recordFeedback({ taskId: 't1', kind: 'not_interested', actor: 'u1' });
  assert.equal(r.ok, true);
  const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
  assert.equal(parsed.version, STATE_VERSION);
  assert.equal(parsed.feedbacks.length, 1);
  const leftovers = fs.readdirSync(dir).filter((f) => f.startsWith('state-missing.json.'));
  assert.deepEqual(leftovers, [], '无 .tmp/.lock 残留');
});

test('存储：损坏 JSON → degraded 明确报错，不静默清空、不覆盖损坏文件', () => {
  const fp = path.join(dir, 'state-corrupt.json');
  fs.writeFileSync(fp, '{ this is not json', 'utf8');
  const before = fs.readFileSync(fp, 'utf8');
  const health = inspectStateFile(fp);
  assert.equal(health.ok, false);
  assert.equal(health.degraded, true);
  const fb = createFeedbackStore({ filePath: fp });
  assert.equal(fb.health().degraded, true);
  const w = fb.recordFeedback({ taskId: 't2', kind: 'dismiss', actor: 'u1' });
  assert.equal(w.ok, false);
  assert.equal(w.code, 'storage_error', '损坏时必须报 storage_error');
  assert.equal(fs.readFileSync(fp, 'utf8'), before, '损坏文件未被覆盖');
  assert.equal(fb.getTaskState({ taskId: 't2', actor: 'u1' }), null, '读不静默造数据');
});

test('存储：版本不符 → degraded', () => {
  const fp = path.join(dir, 'state-version.json');
  fs.writeFileSync(fp, JSON.stringify({ version: 99, feedbacks: [], taskStates: [] }), 'utf8');
  const r = loadState(fp);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'version');
  assert.equal(createFeedbackStore({ filePath: fp }).health().degraded, true);
});

test('存储：写锁被占用 → storage_error(busy)，不覆盖现有数据', () => {
  const fp = path.join(dir, 'state-lock.json');
  const fb = createFeedbackStore({ filePath: fp });
  assert.equal(fb.recordFeedback({ taskId: 't3', kind: 'not_interested', actor: 'u1' }).ok, true);
  const before = fs.readFileSync(fp, 'utf8');
  fs.writeFileSync(fp + '.lock', 'held', 'utf8'); // 模拟另一进程持锁
  const w = fb.recordFeedback({ taskId: 't4', kind: 'dismiss', actor: 'u1' });
  assert.equal(w.ok, false);
  assert.equal(w.code, 'storage_error');
  assert.match(w.message, /busy/);
  assert.equal(fs.readFileSync(fp, 'utf8'), before, '锁冲突时现有数据不被覆盖');
  fs.unlinkSync(fp + '.lock');
  assert.equal(fb.recordFeedback({ taskId: 't4', kind: 'dismiss', actor: 'u1' }).ok, true, '释放锁后恢复可写');
});

// ===== 对象归属负例 =====
test('归属：同 operationId 被另一 actor 复用 → 403（不当幂等）', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-1', actor: 'alice' });
  assert.equal(a.ok, true);
  const b = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-1', actor: 'bob' });
  assert.equal(b.ok, false);
  assert.equal(b.status, 403);
  assert.equal(b.run.id, a.run.id, '指向同一 run');
});

test('归属：readbackRun 带 actor 时核对 run.actor（403/通过）', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-2', actor: 'alice' });
  assert.equal(readbackRun(store, { runId: a.run.id, actor: 'bob' }).status, 403);
  assert.equal(readbackRun(store, { runId: a.run.id, actor: 'alice' }).ok, true);
  assert.equal(readbackRun(store, { runId: a.run.id }).ok, true, '省略 actor 保持旧接口兼容');
});

test('归属：异 actor 确认/取消 403（已有）', async () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-3', actor: 'alice' });
  assert.equal((await confirmRun(store, { runId: a.run.id, actor: 'bob' })).status, 403);
  assert.equal(cancelRun(store, { runId: a.run.id, actor: 'bob' }).status, 403);
});
