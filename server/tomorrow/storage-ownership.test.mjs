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

test('存储：活跃锁（当前进程 PID）被占用 → storage_error(busy)，不覆盖现有数据', () => {
  const fp = path.join(dir, 'state-lock.json');
  const fb = createFeedbackStore({ filePath: fp });
  assert.equal(fb.recordFeedback({ taskId: 't3', kind: 'not_interested', actor: 'u1' }).ok, true);
  const before = fs.readFileSync(fp, 'utf8');
  fs.writeFileSync(fp + '.lock', String(process.pid), 'utf8'); // 活跃进程持锁（PID 存在）
  const w = fb.recordFeedback({ taskId: 't4', kind: 'dismiss', actor: 'u1' });
  assert.equal(w.ok, false);
  assert.equal(w.code, 'storage_error');
  assert.match(w.message, /busy/);
  assert.equal(fs.readFileSync(fp, 'utf8'), before, '锁冲突时现有数据不被覆盖');
  fs.unlinkSync(fp + '.lock');
  assert.equal(fb.recordFeedback({ taskId: 't4', kind: 'dismiss', actor: 'u1' }).ok, true, '释放锁后恢复可写');
});

test('存储：stale 锁（不存在的 PID）→ 自动清理后写成功（崩溃残留恢复）', () => {
  const fp = path.join(dir, 'state-stale-lock.json');
  const fb = createFeedbackStore({ filePath: fp });
  assert.equal(fb.recordFeedback({ taskId: 's1', kind: 'dismiss', actor: 'u1' }).ok, true);
  fs.writeFileSync(fp + '.lock', '999999999', 'utf8'); // 不存在的 PID → stale
  const w = fb.recordFeedback({ taskId: 's2', kind: 'not_interested', actor: 'u1' });
  assert.equal(w.ok, true, 'stale 锁被清理后写成功');
  assert.equal(fs.existsSync(fp + '.lock'), false, 'stale 锁已清理');
  const disk = JSON.parse(fs.readFileSync(fp, 'utf8'));
  assert.equal(disk.feedbacks.length, 2, '两条反馈都保留');
});

test('存储：旧格式锁（无 PID 内容）→ 视为 stale 自动清理', () => {
  const fp = path.join(dir, 'state-legacy-lock.json');
  const fb = createFeedbackStore({ filePath: fp });
  assert.equal(fb.recordFeedback({ taskId: 'l1', kind: 'dismiss', actor: 'u1' }).ok, true);
  fs.writeFileSync(fp + '.lock', 'held', 'utf8'); // 旧格式（无 PID）→ stale
  const w = fb.recordFeedback({ taskId: 'l2', kind: 'not_interested', actor: 'u1' });
  assert.equal(w.ok, true, '旧格式锁被清理后写成功');
});

// ===== Codex 第二轮复审 P1：双实例丢更新 + 缓存健康误报 =====
test('存储：两个实例指向同一路径顺序写 → 磁盘保留两条（锁内 read-modify-write，不丢更新）', () => {
  const fp = path.join(dir, 'state-two-instance.json');
  const A = createFeedbackStore({ filePath: fp });
  const B = createFeedbackStore({ filePath: fp });
  // 各自 health 先读空态（复现 Codex 反例起点）
  assert.equal(A.health().degraded, false);
  assert.equal(B.health().degraded, false);
  const ra = A.recordFeedback({ feedbackId: 'fb-a', taskId: 'ta', kind: 'not_interested', actor: 'u1' });
  const rb = B.recordFeedback({ feedbackId: 'fb-b', taskId: 'tb', kind: 'dismiss', actor: 'u1' });
  assert.equal(ra.ok, true, 'A 写成功');
  assert.equal(rb.ok, true, 'B 写成功');
  const disk = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const ids = disk.feedbacks.map((f) => f.feedbackId).sort();
  assert.deepEqual(ids, ['fb-a', 'fb-b'], '两条反馈都保留（顺序写不丢 a）');
});

test('存储：外部损坏后 health 立即 degraded（无缓存，读磁盘）', () => {
  const fp = path.join(dir, 'state-external-corrupt.json');
  const fb = createFeedbackStore({ filePath: fp });
  assert.equal(fb.recordFeedback({ feedbackId: 'fb-x', taskId: 'tx', kind: 'dismiss', actor: 'u1' }).ok, true);
  assert.equal(fb.health().degraded, false, '写后健康');
  // 外部把文件改成损坏 JSON
  fs.writeFileSync(fp, '{ broken json', 'utf8');
  assert.equal(fb.health().degraded, true, '同一实例（无缓存）立即报 degraded');
  assert.equal(fb.health().code, 'corrupt');
  const w = fb.recordFeedback({ taskId: 'ty', kind: 'dismiss', actor: 'u1' });
  assert.equal(w.ok, false);
  assert.equal(w.code, 'storage_error', '损坏后写返回 storage_error，传到 API 错误状态');
  assert.equal(fb.listFeedback({ actor: 'u1' }).length, 0, '读不静默造数据');
});

test('存储：两实例并发写（同锁竞争）不丢更新', () => {
  const fp = path.join(dir, 'state-concurrent.json');
  const A = createFeedbackStore({ filePath: fp });
  const B = createFeedbackStore({ filePath: fp });
  const ra = A.recordFeedback({ feedbackId: 'fb-c1', taskId: 'tc1', kind: 'dismiss', actor: 'u1' });
  const rb = B.recordFeedback({ feedbackId: 'fb-c2', taskId: 'tc2', kind: 'not_interested', actor: 'u1' });
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  const disk = JSON.parse(fs.readFileSync(fp, 'utf8'));
  assert.equal(disk.feedbacks.length, 2, '并发写不丢更新');
});

// ===== 对象归属负例 =====
test('归属：同 operationId 被另一 actor 复用 → 403（不当幂等，且不泄他人 Run 元数据）', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-1', actor: 'alice' });
  assert.equal(a.ok, true);
  const b = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-1', actor: 'bob' });
  assert.equal(b.ok, false);
  assert.equal(b.status, 403);
  assert.equal(b.forbidden, true);
  assert.equal(b.run, undefined, '403 不携带他人 Run 元数据');
});

test('归属：readbackRun 带 actor 时核对 run.actor（403/通过）', () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-2', actor: 'alice' });
  assert.equal(readbackRun(store, { runId: a.run.id, actor: 'bob' }).status, 403);
  assert.equal(readbackRun(store, { runId: a.run.id, actor: 'alice' }).ok, true);
  assert.equal(readbackRun(store, { runId: a.run.id }).ok, true, '省略 actor 保持旧接口兼容');
});

test('归属：异 actor 确认/取消 403（已有）', async () => {
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: 'op-own-3', actor: 'alice' });
  assert.equal((await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'bob' })).status, 403);
  assert.equal(cancelRun(store, { runId: a.run.id, actor: 'bob' }).status, 403);
});
