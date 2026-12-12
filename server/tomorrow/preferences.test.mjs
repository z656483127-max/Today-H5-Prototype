// 批次B：显式偏好持久化（创建/修改/删除/404/空态）+ 偏好对呈现生效规则
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pref-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { listPrefs, upsertPref, deletePref, applyPrefsToDecision, TASK_STATES, DEFER_TTL_MS, effectiveTaskState, taskVisibleInFeed } = await import('./preferences.js');
const { createFeedbackStore } = await import('./feedback.js');

// 任务呈现状态判定测试用可控 now 的隔离反馈域（与显式偏好库同目录、独立文件）
let NOW = 1_700_000_000_000;
const fb = createFeedbackStore({ filePath: path.join(dir, 'tomorrow-state.json'), now: () => NOW });

test('偏好：创建→列表→修改→删除→空态', () => {
  assert.deepEqual(listPrefs(store, 'demo-operator'), []);
  const c = upsertPref(store, { text: '默认简洁呈现', actor: 'demo-operator' });
  assert.equal(c.ok, true);
  assert.equal(c.created, true);
  const id = c.preference.id;
  assert.equal(listPrefs(store, 'demo-operator').length, 1);
  const m = upsertPref(store, { id, text: '默认简洁呈现（更新）', actor: 'demo-operator' });
  assert.equal(m.ok, true);
  assert.equal(m.modified, true);
  assert.equal(store.explicitPrefs.get(id).text, '默认简洁呈现（更新）');
  const d = deletePref(store, { id, actor: 'demo-operator' });
  assert.equal(d.ok, true);
  assert.equal(d.removed, true);
  assert.deepEqual(listPrefs(store, 'demo-operator'), []);
});

test('偏好失败路径：空文本 400 · 修改不存在 404 · 删除不存在 404 · 重复删除 404', () => {
  assert.equal(upsertPref(store, { text: '  ', actor: 'demo-operator' }).ok, false);
  assert.equal(upsertPref(store, { id: 'pref-nope', text: 'x', actor: 'demo-operator' }).status, 404);
  assert.equal(deletePref(store, { id: 'pref-nope', actor: 'demo-operator' }).status, 404);
  const c = upsertPref(store, { text: '临时', actor: 'demo-operator' });
  deletePref(store, { id: c.preference.id, actor: 'demo-operator' });
  assert.equal(deletePref(store, { id: c.preference.id, actor: 'demo-operator' }).status, 404, '重复删除 404');
});

test('偏好对呈现生效（OWN 规则）：含「简洁」→ give_now 降级 give_brief；删除后恢复', () => {
  assert.deepEqual(applyPrefsToDecision('give_now', []), { decision: 'give_now' });
  assert.deepEqual(applyPrefsToDecision('give_now', [{ text: '默认简洁' }]), { decision: 'give_brief', reasonSuffix: '（按偏好：默认简洁）' });
  assert.deepEqual(applyPrefsToDecision('give_brief', [{ text: '默认简洁' }]), { decision: 'give_brief' }, '非 give_now 不受影响');
  assert.deepEqual(applyPrefsToDecision('give_now', [{ text: '晚上少推送' }]), { decision: 'give_now' }, '无匹配偏好不生效');
});

// ============ 批次B：deferred/muted 判定（OWN 规则版，非 Today user_state 算法） ============

test('B1 冻结常量与状态枚举', () => {
  assert.deepEqual(TASK_STATES, ['pending', 'deferred', 'muted'], '冻结状态枚举');
  assert.equal(DEFER_TTL_MS, 24 * 60 * 60 * 1000, '冻结：deferred 默认 24h');
});

test('B2 effectiveTaskState：deferred 到期自动恢复 pending（可控 now）', () => {
  const T = 1_700_000_000_000;
  assert.equal(effectiveTaskState(null, T), 'pending', '无记录 = pending');
  assert.equal(effectiveTaskState({ state: 'pending', deferredUntil: null }, T), 'pending');
  assert.equal(effectiveTaskState({ state: 'muted', deferredUntil: null }, T + 100 * 86400e3), 'muted', 'muted 不自动恢复');
  const deferred = { state: 'deferred', deferredUntil: T + DEFER_TTL_MS };
  assert.equal(effectiveTaskState(deferred, T + DEFER_TTL_MS - 1), 'deferred', '到期前一毫秒仍 deferred');
  assert.equal(effectiveTaskState(deferred, T + DEFER_TTL_MS), 'pending', '到期即恢复 pending');
  assert.equal(effectiveTaskState({ state: 'deferred', deferredUntil: null }, T), 'deferred', '无期限的异常记录保持 deferred');
  assert.equal(effectiveTaskState({ state: 'weird' }, T), 'pending', '未知状态视为 pending');
});

test('B3 taskVisibleInFeed：pending 出现；deferred 未到期不出现、到期出现；muted 不出现', () => {
  const T = 1_700_000_000_000;
  assert.equal(taskVisibleInFeed(null, T), true);
  assert.equal(taskVisibleInFeed({ state: 'pending', deferredUntil: null }, T), true);
  assert.equal(taskVisibleInFeed({ state: 'deferred', deferredUntil: T + 1000 }, T), false, 'deferred 期间不出现');
  assert.equal(taskVisibleInFeed({ state: 'deferred', deferredUntil: T - 1 }, T), true, 'deferred 到期后出现');
  assert.equal(taskVisibleInFeed({ state: 'muted', deferredUntil: null }, T), false, 'muted 不出现');
});

test('B4 落库集成：deferred 24h 到期自动恢复；muted 持久直到手动恢复（可控 now）', () => {
  const T = 2_000_000_000_000;
  NOW = T;
  const d = fb.setTaskState({ taskId: 'pt-1', actor: 'demo-operator', state: 'deferred' });
  assert.equal(d.ok, true);
  assert.equal(d.state.deferredUntil, T + DEFER_TTL_MS, '默认 ttl 24h');
  NOW = T + DEFER_TTL_MS - 1;
  assert.equal(fb.getTaskState({ taskId: 'pt-1', actor: 'demo-operator' }).state, 'deferred');
  assert.equal(taskVisibleInFeed(fb.getTaskState({ taskId: 'pt-1', actor: 'demo-operator' }), NOW), false, 'deferred 期间 feed 不出现');
  NOW = T + DEFER_TTL_MS;
  assert.equal(fb.getTaskState({ taskId: 'pt-1', actor: 'demo-operator' }).state, 'pending', '到期自动恢复');
  assert.equal(taskVisibleInFeed(fb.getTaskState({ taskId: 'pt-1', actor: 'demo-operator' }), NOW), true, '恢复后 feed 出现');
  // muted：持久直到手动恢复
  NOW = T;
  assert.equal(fb.setTaskState({ taskId: 'pt-2', actor: 'demo-operator', state: 'muted' }).ok, true);
  NOW = T + 100 * 86400e3;
  assert.equal(fb.getTaskState({ taskId: 'pt-2', actor: 'demo-operator' }).state, 'muted', '100 天后仍 muted');
  assert.equal(taskVisibleInFeed(fb.getTaskState({ taskId: 'pt-2', actor: 'demo-operator' }), NOW), false);
  assert.equal(fb.restoreTaskState({ taskId: 'pt-2', actor: 'demo-operator' }).ok, true);
  assert.equal(taskVisibleInFeed(fb.getTaskState({ taskId: 'pt-2', actor: 'demo-operator' }), NOW), true, '手动恢复后出现');
});

test('B5 撤回（删除）后恢复默认：反馈删除不影响其他任务', () => {
  const f1 = fb.recordFeedback({ taskId: 'pt-3', kind: 'not_interested', actor: 'demo-operator' });
  const f2 = fb.recordFeedback({ taskId: 'pt-4', kind: 'dismiss', actor: 'demo-operator' });
  assert.equal(f1.ok, true);
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 'pt-3' }), ['not_interested']);
  assert.equal(fb.revokeFeedback({ feedbackId: f1.feedback.feedbackId, actor: 'demo-operator' }).ok, true);
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 'pt-3' }), [], '撤回后恢复默认');
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 'pt-4' }), ['dismiss'], '其他任务反馈不受影响');
  assert.equal(fb.listFeedback({ taskId: 'pt-4' })[0].feedbackId, f2.feedback.feedbackId);
});

// 修（2026-12-12 DSH，Codex 建议）：经典版设置项（setting-*：主题/字号/语音）不应经偏好接口删除。
// 前端 Preferences.jsx 已拦截；后端 deletePref 原先直接删 → API 级可删掉经典版设置（我实测删过 setting-theme）。
test('deletePref：拒绝删除 setting-* 经典版设置（后端防御深度）', () => {
  // 保护在 id 前缀检查（先于存在性/存储），所以不管设置项在不在，都必须是 403 而不是删除/404。
  const d = deletePref(store, { id: 'setting-theme', actor: 'demo-operator' });
  assert.equal(d.ok, false, '设置项不可删');
  assert.equal(d.code, 'preference_protected');
  assert.equal(d.status, 403);
  const d2 = deletePref(store, { id: 'setting-voice-tts', actor: 'demo-operator' });
  assert.equal(d2.code, 'preference_protected', '语音设置同样受保护');
});
