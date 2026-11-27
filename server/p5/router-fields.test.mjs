// H5 router 字段：reasonCode（机器可读）+ confidence（null=规则确定性，非模型分数）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route } from './router.js';
import { validateProposal } from './schema.mjs';

test('act+high → fast，reasonCode 含 urgency:high，confidence=null', () => {
  const r = route({ eventId: 'e1', intent: 'act', urgency: 'high' });
  assert.equal(r.ok, true);
  assert.equal(r.proposal.route, 'fast');
  assert.equal(r.proposal.reasonCode, 'rule_hit:intent=act+urgency:high');
  assert.equal(r.proposal.confidence, null);
  assert.equal(validateProposal(r.proposal).ok, true);
});

test('inform+low → pool，reasonCode 机器可读', () => {
  const r = route({ eventId: 'e2', intent: 'inform', urgency: 'low' });
  assert.equal(r.proposal.route, 'pool');
  assert.equal(r.proposal.reasonCode, 'rule_hit:intent=inform');
  assert.equal(r.proposal.confidence, null);
});

test('未知 intent → abstained + reasonCode', () => {
  const r = route({ eventId: 'e3', intent: 'weird', urgency: 'low' });
  assert.equal(r.abstained, true);
  assert.equal(r.reasonCode, 'no_route_rule_for_intent:weird');
  assert.equal(r.confidence, null);
});

test('tag 拒答 → abstained + tag_abstain', () => {
  const r = route({ abstain: true, abstainReason: 'x' });
  assert.equal(r.abstained, true);
  assert.equal(r.reasonCode, 'tag_abstain');
});

test('validateProposal：confidence 越界/非 null 数字拒', () => {
  const base = route({ eventId: 'e4', intent: 'inform', urgency: 'low' }).proposal;
  assert.equal(validateProposal({ ...base, confidence: 2 }).ok, false);
  assert.equal(validateProposal({ ...base, confidence: 'x' }).ok, false);
  assert.equal(validateProposal({ ...base, reasonCode: 5 }).ok, false);
});
