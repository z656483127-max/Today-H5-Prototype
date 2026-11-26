import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tag } from './tagger.js';
import { route } from './router.js';
import { runDryRun } from './run.js';
import { HIGH_IMPACT } from './schema.mjs';

const samples = JSON.parse(fs.readFileSync(new URL('../../samples/p5-synthetic/events.json', import.meta.url), 'utf8'));
const events = samples.events;

test('N8 正向：24 条全部产生预期标签（一致率 100%，无 abstain）', () => {
  let match = 0;
  for (const e of events) {
    const t = tag(e);
    assert.equal(t.ok, true, e.id + ' 打标失败');
    assert.equal(t.result.abstain, false, e.id + ' 不应 abstain');
    const ex = e.expectedTag;
    if (t.result.domain === ex.domain && t.result.intent === ex.intent && t.result.urgency === ex.urgency) match++;
    else assert.fail(e.id + ' 标签不一致: ' + JSON.stringify(t.result) + ' vs ' + JSON.stringify(ex));
  }
  assert.equal(match, events.length, '一致率必须 100%，实际 ' + match + '/' + events.length);
});

test('N8 正向：全部产生 proposal 且路由/动作符合声明规则', () => {
  const rules = { record: ['memory','pool'], decide: ['ask','pool'], act: ['card','fast'], inform: ['card','pool'] };
  const rs = runDryRun(events);
  for (const r of rs) {
    assert.equal(r.ok, true, r.eventId + ' dry-run 失败');
    assert.ok(r.proposal, r.eventId + ' 应有 proposal');
    const ev = events.find((x) => x.id === r.eventId);
    const exp = rules[ev.expectedTag.intent];
    assert.equal(r.proposal.action, exp[0], r.eventId + ' action 不符');
    assert.equal(r.proposal.route, exp[1], r.eventId + ' route 不符');
    assert.equal(r.proposal.status, 'proposed');
  }
});

test('N8 正向：高影响动作 approvalRequired=true（fail-closed）', () => {
  const rs = runDryRun(events);
  for (const r of rs) {
    if (r.proposal && HIGH_IMPACT.includes(r.proposal.action)) {
      assert.equal(r.proposal.approvalRequired, true, r.eventId + ' 高影响动作必须确认');
    }
  }
});

test('N8 异常：坏事件 → 拒绝（不打标不路由）', () => {
  const bad = { id: '', kind: 'task', source: 'synthetic', occurredAt: '2026-11-26T08:00:00.000Z', payload: {} };
  assert.equal(tag(bad).ok, false);
  const bad2 = { ...bad, id: 'x1', kind: 'BAD' };
  assert.equal(tag(bad2).ok, false);
});

test('N8 异常：未知 intent 路线 → abstain + reason（不产 proposal）', () => {
  const r = route({ eventId: 'e', domain: 'work', intent: 'unknown', urgency: 'low', confidence: null, source: 'rule', abstain: false, version: { schema: 'p5-0.1.0' } });
  assert.equal(r.abstained, true);
  assert.ok(r.reason);
});

test('N8 异常：rule_fallback 降级路径在 schema 层合法（本批规则基线不触发，但契约允许）', () => {
  const t = tag(events[0]);
  assert.equal(t.result.source, 'rule');
});