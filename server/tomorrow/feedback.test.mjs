// 批次B：显式反馈最小作用域（记录/撤回/作用域/错误格式）+ 任务呈现状态落库（OWN 规则版）
// 每测试文件独立库：mkdtemp + STORE_BACKEND=sqlite + STORE_DATA_DIR/P5_STORE_PATH → 顶层 await 动态 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

await import('../store/index.js'); // 环境契约：隔离库就绪（反馈域不依赖 store 表，但按契约隔离）
const { createFeedbackStore, FEEDBACK_KINDS } = await import('./feedback.js');
const { DEFER_TTL_MS, taskVisibleInFeed } = await import('./preferences.js');

let NOW = 1_700_000_000_000; // 可控 now 注入
const fb = createFeedbackStore({ filePath: path.join(dir, 'tomorrow-state.json'), now: () => NOW });

test('FB1 一条反馈只作用于对应 taskId/主题；撤回不影响其他', () => {
  assert.deepEqual(FEEDBACK_KINDS, ['not_interested', 'dismiss', 'rating', 'reaction'], '统一反馈模型（2026-11-30 圆桌：修反馈信道断链，卡片两类+消息 rating/reaction）');
  const a = fb.recordFeedback({ taskId: 't1', kind: 'not_interested', actor: 'u1' });
  const b = fb.recordFeedback({ taskId: 't2', kind: 'dismiss', actor: 'u1' });
  const c = fb.recordFeedback({ theme: 'daily', kind: 'dismiss', actor: 'u1' });
  assert.equal(a.ok, true);
  assert.ok(typeof a.feedback.feedbackId === 'string' && a.feedback.feedbackId.length > 0, '服务端生成 feedbackId');
  assert.equal(a.feedback.kind, 'not_interested');
  assert.equal(a.feedback.actor, 'u1');
  // 作用域：只命中对应 taskId / theme
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't1' }), ['not_interested'], '只命中 t1');
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't2' }), ['dismiss'], '只命中 t2');
  assert.deepEqual(fb.feedbackKindsFor({ theme: 'daily' }), ['dismiss'], '只命中 theme=daily');
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't1', theme: 'daily' }), [], '任务反馈不泄漏到主题查询');
  assert.deepEqual(fb.feedbackKindsFor({ theme: 'other' }), [], '主题反馈不泄漏到其他主题');
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't3' }), [], '未绑定任务无命中');
  // 撤回 t1 的反馈 → t1 恢复默认（无命中），其他任务/主题不受影响
  const rv = fb.revokeFeedback({ feedbackId: a.feedback.feedbackId, actor: 'u1' });
  assert.equal(rv.ok, true);
  assert.equal(rv.removed, true);
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't1' }), [], '撤回后恢复默认');
  assert.equal(fb.listFeedback({ taskId: 't2' }).length, 1, '撤回不影响 t2');
  assert.equal(fb.listFeedback({ taskId: 't2' })[0].feedbackId, b.feedback.feedbackId);
  assert.equal(fb.listFeedback({ theme: 'daily' }).length, 1, '撤回不影响 theme=daily');
  assert.equal(fb.listFeedback({ theme: 'daily' })[0].feedbackId, c.feedback.feedbackId);
});

test('FB2 错误格式与冲突/404/403：{object:error,code,message}', () => {
  const badKind = fb.recordFeedback({ taskId: 'x', kind: 'bad-kind', actor: 'u1' });
  assert.equal(badKind.ok, false);
  assert.deepEqual({ object: badKind.object, code: badKind.code }, { object: 'error', code: 'invalid_input' });
  assert.equal(fb.recordFeedback({ kind: 'not_interested', actor: 'u1' }).code, 'invalid_input', '无绑定拒绝');
  assert.equal(fb.recordFeedback({ kind: 'not_interested', taskId: 'x' }).code, 'invalid_input', '无 actor 拒绝');
  const f1 = fb.recordFeedback({ feedbackId: 'fb-fixed', taskId: 'x1', kind: 'dismiss', actor: 'u1' });
  assert.equal(f1.ok, true);
  const dup = fb.recordFeedback({ feedbackId: 'fb-fixed', taskId: 'x1', kind: 'dismiss', actor: 'u1' });
  assert.equal(dup.ok, false);
  assert.equal(dup.object, 'error');
  assert.equal(dup.code, 'conflict', '重复 feedbackId → conflict');
  assert.equal(fb.revokeFeedback({ feedbackId: 'fb-nope', actor: 'u1' }).code, 'not_found', '撤回不存在 → not_found');
  assert.equal(fb.revokeFeedback({ feedbackId: 'fb-fixed', actor: 'u2' }).code, 'forbidden', '非 owner 撤回 → forbidden');
  assert.equal(fb.listFeedback({ taskId: 'x1' }).length, 1, '拒绝的撤回不删除记录');
  assert.equal(fb.revokeFeedback({ feedbackId: 'fb-fixed', actor: 'u1' }).ok, true);
});

test('FB3 deferred 默认 24h 到期自动恢复（可控 now 注入 + 落库归一）', () => {
  const T = 1_700_000_000_000;
  NOW = T;
  const r = fb.setTaskState({ taskId: 't9', actor: 'u1', state: 'deferred' });
  assert.equal(r.ok, true);
  assert.equal(r.state.deferredUntil, T + DEFER_TTL_MS, '默认 ttl = 24h');
  NOW = T + DEFER_TTL_MS - 1;
  assert.equal(fb.getTaskState({ taskId: 't9', actor: 'u1' }).state, 'deferred', '到期前保持 deferred');
  NOW = T + DEFER_TTL_MS;
  const got = fb.getTaskState({ taskId: 't9', actor: 'u1' });
  assert.equal(got.state, 'pending', '到期自动恢复 pending');
  assert.equal(got.deferredUntil, null, '恢复后无期限');
  assert.deepEqual(fb.listTaskStates({ actor: 'u1' }).map((x) => x.state), ['pending'], '归一结果已落库');
});

test('FB4 muted 持久直到手动恢复；期间 feed 判定不出现', () => {
  const T = 1_700_000_000_000;
  NOW = T;
  const m = fb.setTaskState({ taskId: 't10', actor: 'u3', state: 'muted' });
  assert.equal(m.ok, true);
  assert.equal(m.state.deferredUntil, null, 'muted 无期限');
  NOW = T + 100 * 24 * 3600 * 1000; // 100 天后
  const got = fb.getTaskState({ taskId: 't10', actor: 'u3' });
  assert.equal(got.state, 'muted', '100 天后仍 muted（不自动恢复）');
  assert.equal(taskVisibleInFeed(got, NOW), false, 'muted 期间 feed 不出现');
  const rr = fb.restoreTaskState({ taskId: 't10', actor: 'u3' });
  assert.equal(rr.ok, true);
  assert.equal(rr.state.state, 'pending');
  assert.equal(taskVisibleInFeed(fb.getTaskState({ taskId: 't10', actor: 'u3' }), NOW), true, '手动恢复后 feed 出现');
});

test('FB5 非法状态/参数拒绝且不落库', () => {
  const bad = fb.setTaskState({ taskId: 't11', actor: 'u4', state: 'blocked' });
  assert.equal(bad.ok, false);
  assert.deepEqual({ object: bad.object, code: bad.code }, { object: 'error', code: 'invalid_input' });
  assert.equal(fb.setTaskState({ taskId: 't11', actor: '', state: 'muted' }).code, 'invalid_input');
  assert.equal(fb.setTaskState({ taskId: '', actor: 'u4', state: 'muted' }).code, 'invalid_input');
  assert.equal(fb.setTaskState({ taskId: 't11', actor: 'u4', state: 'deferred', ttlMs: -1 }).code, 'invalid_input');
  assert.equal(fb.getTaskState({ taskId: 't11', actor: 'u4' }), null, '非法写不落库');
});
