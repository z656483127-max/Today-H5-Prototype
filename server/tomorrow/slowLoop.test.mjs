import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFeedbackStore } from './feedback.js';
import { normalizeQualityTags, QUALITY_TAG_FEEDBACK_KIND } from './qualityTags.js';
import { SIGNAL_WINDOW_MS } from './judge/feedbackSignals.js';
import { slowLoopPlan, slowLoopSignalsOf, SLOW_LOOP_ACTIONS } from './slowLoop.js';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const counts = { helpfulness: { no: 3, yes: 2 } };
const signal = (props) => ({ lastAt: NOW - 1000, ...props });
const plan = (signals, qualityCounts = counts) => slowLoopPlan({ signals, qualityCounts, now: NOW }).adjustments;

test('慢回路：明确拒绝越过计数门槛才建议静音，两个拒绝仅建议降档', () => {
  assert.deepEqual(plan({ c: signal({ notInterested: 1 }), b: signal({ notInterested: 2 }), a: signal({ notInterested: 3 }) })
    .map(({ topic, action }) => [topic, action]), [['a', 'mute'], ['b', 'demote']]);
  assert.equal(plan({ a: signal({ notInterested: 3 }) }, {})[0].action, 'demote');
});

test('慢回路：旧信号、未来信号和全局计数不能单独调整主题', () => {
  assert.deepEqual(plan({
    old: { lastAt: NOW - SIGNAL_WINDOW_MS, notInterested: 10 },
    future: { lastAt: NOW + 1, notInterested: 10 },
    noTopicEvidence: signal({}),
  }), []);
});

test('慢回路：欠选或正反馈有冲突时维持现状，过选可以支持降档', () => {
  const result = plan({
    first: signal({ notInterested: 4, ratedUp: 1 }),
    second: signal({ notInterested: 4, qualityTags: { under_selected: 1 } }),
    third: signal({ qualityTags: { over_selected: 2 } }),
  });
  assert.deepEqual(result.map(({ topic, action }) => [topic, action]), [['third', 'demote']]);
});

test('慢回路：只为自己造成的静音建议恢复，始终保护用户静音和禁忌', () => {
  const muted = signal({ ratedUp: 2, mutedBySlowLoop: true });
  const result = plan({
    one: muted,
    taboo: { ...muted, taboo: true },
    explicit: { ...muted, mutedByUser: true },
    none: { ...muted, mutedBySlowLoop: false },
    conflicted: { ...muted, notInterested: 1 },
  });
  assert.deepEqual(result.map(({ topic, action }) => [topic, action]), [['one', 'unmute']]);
});

test('慢回路：同一对象的重复提交只计一次，且忽略越界、机器人及其他账号的信号', () => {
  const base = { actor: 'a', theme: 'one', kind: 'rating', rating: 'down', qualityTags: ['over_selected'], createdAt: NOW, taskId: 't1' };
  const result = slowLoopSignalsOf({ actor: 'a', now: NOW, feedbacks: [
    base, { ...base, feedbackId: 'fb2' }, { ...base, taskId: 't2' },
    { ...base, taskId: 't3', by: 'ai' }, { ...base, taskId: 't4', actor: 'b' },
    { ...base, taskId: 't5', createdAt: NOW + 1 }, { ...base, taskId: 't6', createdAt: NOW - SIGNAL_WINDOW_MS },
  ] });
  assert.deepEqual(result, { one: { lastAt: NOW, notInterested: 0, ratedDown: 2, ratedUp: 0, qualityTags: { over_selected: 2 } } });
});

test('慢回路：只输出许可动作和可读依据，不修改输入及其计数', () => {
  const signals = Object.freeze({ a: Object.freeze(signal({ notInterested: 2 })) });
  const result = plan(signals);
  assert.equal(result.length, 1);
  assert.deepEqual(Object.keys(result[0]), ['topic', 'action', 'basis']);
  assert.ok(SLOW_LOOP_ACTIONS.includes(result[0].action));
  assert.doesNotMatch(result[0].basis, /评分|百分比|焦虑|[%％]|\d/u);
  assert.deepEqual(plan(signals), result);
});

test('质量签：九签都有兼容反馈类型，旧理由仅做明确映射', () => {
  assert.equal(Object.keys(QUALITY_TAG_FEEDBACK_KIND).length, 9);
  assert.deepEqual(normalizeQualityTags({ kind: 'rating', rating: 'down', reasons: ['too_verbose', 'wrong_timing', 'fact_error'] }).tags, ['poor_wording']);
  assert.equal(normalizeQualityTags({ kind: 'rating', rating: 'up', qualityTags: ['stale'] }).ok, false);
  assert.equal(normalizeQualityTags({ kind: 'rating', rating: 'down', qualityTags: ['unknown'] }).code, 'invalid_input');
});

test('质量签：与反馈一次落盘，重开可读，撤回后信号消失', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-quality-tags-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'feedback.json');
  const create = () => createFeedbackStore({ filePath, now: () => NOW });
  const a = create();
  const base = { actor: 'a', msgId: 'message', kind: 'rating', rating: 'down', theme: 'topic' };
  assert.equal(a.recordFeedback({ ...base, qualityTags: ['wrong'] }).ok, false);
  const r = a.recordFeedback({ ...base, qualityTags: ['over_selected', 'over_selected', 'unsupported_fact'] });
  assert.deepEqual(r.feedback.qualityTags, ['over_selected', 'unsupported_fact']);
  const b = create();
  assert.deepEqual(b.listFeedback({ actor: 'a' })[0].qualityTags, r.feedback.qualityTags);
  assert.deepEqual(b.listFeedback({ actor: 'b' }), []);
  assert.equal(b.revokeFeedback({ actor: 'a', feedbackId: r.feedback.feedbackId }).ok, true);
  assert.deepEqual(slowLoopSignalsOf({ actor: 'a', feedbacks: b.listFeedback({ actor: 'a' }), now: NOW }), {});
});
