// H9 简报：proposal 格（false=已保存成果非模型建议）+ evidenceRefs 证据 ID 级回指。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefOf } from './brief.js';

test('四层简报带 evidenceRefs 逐项回指 + proposal=false', () => {
  const b = briefOf({
    id: 't1',
    name: '任务',
    result: {
      title: '结论',
      runId: 'r1',
      evidence: { sourceText: '明天开会', quotes: ['明天开会', '联系王总'], refs: ['item:0', 'item:1'], occurredAt: '2026-11-27T10:00:00Z', freshUntil: '2026-11-28T10:00:00Z' },
      uncertainties: ['时间未提供'],
    },
  });
  assert.deepEqual(b.evidence, ['明天开会', '联系王总']);
  assert.deepEqual(b.evidenceRefs, ['item:0', 'item:1']);
  assert.equal(b.proposal, false);
  assert.equal(b.source.occurredAt, '2026-11-27T10:00:00Z');
});

test('quotes 为空回退 sourceText 时 evidenceRefs=[]（无条目级回指）', () => {
  const b = briefOf({ id: 't2', result: { title: 'ok', evidence: { sourceText: '原文', quotes: [] } } });
  assert.deepEqual(b.evidence, ['原文']);
  assert.deepEqual(b.evidenceRefs, []);
  assert.equal(b.proposal, false);
});

test('旧结果（无 evidence）安全降级', () => {
  const b = briefOf({ id: 't3', name: 'n', result: { title: 't' } });
  assert.deepEqual(b.evidence, []);
  assert.deepEqual(b.evidenceRefs, []);
  assert.equal(b.proposal, false);
  assert.equal(b.source.text, null);
});
