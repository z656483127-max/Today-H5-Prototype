// H4 证据链测试：构建/归一/规则版落库/确认读回/补答对齐。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidence, normalizeEvidence, EVIDENCE_TTL_MS } from './evidenceChain.js';
import { generateChecklist } from './rules.js';

const T0 = Date.parse('2026-11-27T12:00:00Z');

test('buildEvidence：refs 与 quotes 对齐、url=null、freshUntil=occurredAt+24h', () => {
  const e = buildEvidence({ sourceText: '原文', quotes: ['q1', 'q2'], refs: ['item:0', 'item:1'], now: () => T0 });
  assert.equal(e.sourceText, '原文');
  assert.deepEqual(e.quotes, ['q1', 'q2']);
  assert.deepEqual(e.refs, ['item:0', 'item:1']);
  assert.equal(e.url, null);
  assert.equal(e.occurredAt, new Date(T0).toISOString());
  assert.equal(e.freshUntil, new Date(T0 + EVIDENCE_TTL_MS).toISOString());
});

test('normalizeEvidence：旧形状（无 refs/url/时间）补默认值', () => {
  const n = normalizeEvidence({ sourceText: 'old', quotes: ['q'] });
  assert.equal(n.sourceText, 'old');
  assert.deepEqual(n.quotes, ['q']);
  assert.deepEqual(n.refs, []);
  assert.equal(n.url, null);
  assert.equal(n.occurredAt, null);
  assert.equal(n.freshUntil, null);
});

test('normalizeEvidence：异常数据不抛错', () => {
  const n = normalizeEvidence(null);
  assert.equal(n.sourceText, '');
  const m = normalizeEvidence({ sourceText: 5, quotes: [1, 'q', null] });
  assert.equal(m.sourceText, '');
  assert.deepEqual(m.quotes, ['q']);
});

test('规则版草案证据链字段落库', () => {
  const g = generateChecklist('明天下午把合作方案发给王总确认');
  assert.equal(g.ok, true);
  const ev = g.draft.evidence;
  assert.ok(Array.isArray(ev.refs) && ev.refs.length === g.draft.items.length);
  assert.ok(ev.refs.every((r, i) => r === 'item:' + i));
  assert.equal(ev.url, null);
  assert.ok(ev.occurredAt && !Number.isNaN(Date.parse(ev.occurredAt)));
  assert.equal(ev.freshUntil, new Date(Date.parse(ev.occurredAt) + EVIDENCE_TTL_MS).toISOString());
  // 每项 sourceQuote 都出自 sourceText（不编造）
  for (const it of g.draft.items) assert.ok(g.draft.evidence.sourceText.includes(it.sourceQuote.split('\n')[0]));
});

test('补答追加说明行进 quotes，不进 refs（refs 只描述原始条目）', () => {
  const g = generateChecklist('明天下午把合作方案发给王总确认');
  const ev = g.draft.evidence;
  const refsBefore = ev.refs.slice();
  ev.sourceText += '\n用户补充第1项说明：13800001234';
  ev.quotes = [...new Set([...ev.quotes, '用户补充第1项说明：13800001234'])];
  assert.deepEqual(ev.refs, refsBefore, 'refs 不变');
  assert.ok(ev.quotes.includes('用户补充第1项说明：13800001234'));
});
