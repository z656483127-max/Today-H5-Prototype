import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEvent, validateTagResult, validateProposal, validateFeedback, validatePolicyVersion, validateTrace, HIGH_IMPACT } from './schema.mjs';

const okEvent = { id: 'e1', kind: 'task', source: 'synthetic', occurredAt: '2026-11-26T08:00:00.000Z', payload: { title: 'synthetic' } };
const okTag = { eventId: 'e1', domain: 'work', intent: 'act', urgency: 'normal', confidence: null, source: 'rule', abstain: false, version: { schema: 'p5-0.1.0' } };
const okProposal = { id: 'p1', eventIds: ['e1'], route: 'fast', action: 'card', reason: 'synthetic', policyVersion: 'v1', status: 'proposed', approvalRequired: false };
const okFeedback = { id: 'f1', decisionId: 'p1', kind: 'useful', policyVersion: 'v1', createdAt: '2026-11-26T08:01:00.000Z' };
const okPolicy = { version: 'v1', rules: [{ id: 'r1', effect: 'fast' }], updatedAt: '2026-11-26T00:00:00.000Z', source: 'rule' };
const okTrace = { id: 't1', correlationId: 'c1', policyVersion: 'v1', status: 'ok', sourceType: 'rule', at: '2026-11-26T08:02:00.000Z' };

test('event: 合法通过', () => { assert.deepEqual(validateEvent(okEvent), { ok: true, errors: [] }); });
test('event: 缺 id / 坏 kind / 坏时间 → 拒绝', () => {
  assert.equal(validateEvent({ ...okEvent, id: '' }).ok, false);
  assert.equal(validateEvent({ ...okEvent, kind: 'BAD' }).ok, false);
  assert.equal(validateEvent({ ...okEvent, occurredAt: 'not-a-date' }).ok, false);
});
test('tag: 合法通过（confidence=null 表示未校准）', () => { assert.equal(validateTagResult(okTag).ok, true); });
test('tag: rule_fallback 源合法；abstain=true 必须带 reason', () => {
  assert.equal(validateTagResult({ ...okTag, source: 'rule_fallback' }).ok, true);
  assert.equal(validateTagResult({ ...okTag, abstain: true, abstainReason: 'unknown' }).ok, true);
  assert.equal(validateTagResult({ ...okTag, abstain: true }).ok, false);
});
test('tag: 非法枚举 / confidence 越界 → 拒绝', () => {
  assert.equal(validateTagResult({ ...okTag, intent: 'BAD' }).ok, false);
  assert.equal(validateTagResult({ ...okTag, confidence: 1.5 }).ok, false);
});
test('proposal: 合法通过', () => { assert.equal(validateProposal(okProposal).ok, true); });
test('proposal: 高影响动作 fail-closed（必须 approvalRequired）', () => {
  for (const a of HIGH_IMPACT) {
    assert.equal(validateProposal({ ...okProposal, action: a, approvalRequired: true }).ok, true, a + ' 应通过（已确认）');
    assert.equal(validateProposal({ ...okProposal, action: a, approvalRequired: false }).ok, false, a + ' 应拒绝（未确认）');
  }
});
test('proposal: 空 eventIds / 坏 route → 拒绝', () => {
  assert.equal(validateProposal({ ...okProposal, eventIds: [] }).ok, false);
  assert.equal(validateProposal({ ...okProposal, route: 'BAD' }).ok, false);
});
test('feedback: 合法 + expectedOutcome 校验', () => {
  assert.equal(validateFeedback(okFeedback).ok, true);
  assert.equal(validateFeedback({ ...okFeedback, expectedOutcome: 'deliver' }).ok, true);
  assert.equal(validateFeedback({ ...okFeedback, expectedOutcome: 'BAD' }).ok, false);
});
test('policy: 合法 + rules 坏 effect 拒绝', () => {
  assert.equal(validatePolicyVersion(okPolicy).ok, true);
  assert.equal(validatePolicyVersion({ ...okPolicy, rules: [{ id: 'r', effect: 'BAD' }] }).ok, false);
});
test('trace: 合法 + 缺 correlationId 拒绝', () => {
  assert.equal(validateTrace(okTrace).ok, true);
  assert.equal(validateTrace({ ...okTrace, correlationId: '' }).ok, false);
});