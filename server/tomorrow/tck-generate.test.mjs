// 明天页卡：判断层 AI 选题（cardTopics）+ 生成层写卡（tckCard）。模型用桩，不发真实请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectCardTopics, gateInputs } from './judge/cardTopics.js';
import { writeTckCard, generateTckCards, templateSource, sanitizeText } from './generate/tckCard.js';
import { readZip } from '../tck/zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = fs.readFileSync(path.join(HERE, '../tck/samples/followup.tck.tsx'), 'utf8');
const facts = [
  { id: 'conv:c1:m1', source: 'conversation', kind: 'qa', text: '报销发票抬头开公司全称还是分公司？', occurredAt: '2026-12-03T10:00:00+08:00' },
  { id: 'conv:c1:m2', source: 'conversation', kind: 'qa', text: '我周五前要把报销单交上去', occurredAt: '2026-12-03T10:05:00+08:00' },
];
const feedItems = [{ id: 't1', name: '交报销单', decision: 'give_now' }, { id: 't2', name: '被屏蔽的事', decision: 'give_now', suppressed: true }];
const stub = (...outs) => { let i = 0; const calls = []; return { calls, async complete(a) { calls.push(a); const o = outs[Math.min(i++, outs.length - 1)]; return typeof o === 'function' ? o(a) : o; } }; };

test('选题：规则硬闸先于模型——被屏蔽事项不进模型输入', () => {
  const g = gateInputs({ facts, feedItems });
  assert.deepEqual(g.feedItems.map((i) => i.id), ['t1']);
});

test('选题：AI 决定；只保留引用真实素材的题目；编造引用被丢弃', async () => {
  const llm = stub({ content: JSON.stringify({ topics: [
    { title: '报销抬头还没定', why: '周五截止', kind: 'commitment', factIds: ['conv:c1:m1', 'conv:c1:m2'] },
    { title: '编造的事', why: 'x', factIds: ['conv:nope'] },
  ] }) });
  const r = await selectCardTopics({ facts, feedItems, llm });
  assert.equal(r.basis, 'model');
  assert.equal(r.topics.length, 1);
  assert.deepEqual(r.topics[0].factIds, ['conv:c1:m1', 'conv:c1:m2']);
  assert.equal(r.dropped.length, 1);
  assert.doesNotMatch(llm.calls[0].messages[1].content, /被屏蔽的事/);
});

test('选题：模型返回空=今天不说；模型失败/mock/坏 JSON → 规则兜底', async () => {
  assert.deepEqual((await selectCardTopics({ facts, feedItems, llm: stub({ content: '{"topics":[]}' }) })).topics, []);
  for (const out of [{ ok: false, code: 'provider_error' }, { mocked: true, content: '{}' }, { content: 'not json' }]) {
    const r = await selectCardTopics({ facts, feedItems, llm: stub(out) });
    assert.equal(r.basis, 'rule'); assert.equal(r.topics[0].taskId, 't1');
  }
});

test('写卡：模型首次不过闸门 → 带错误重写 → 通过（basis=model）', async () => {
  const bad = '```tsx\nexport default function C(){ window.x=1; return null }\n```';
  const llm = stub({ content: bad }, { content: '```tsx\n' + SAMPLE + '\n```' });
  const r = await writeTckCard({ topic: { title: '报销抬头还没定', factIds: ['conv:c1:m1'] }, facts, id: 'card.x', llm });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.basis, 'model'); assert.equal(r.attempts, 2);
  assert.match(llm.calls[1].messages.at(-1).content, /没有通过检查/);
  assert.equal(JSON.parse(readZip(r.zip).get('manifest.json')).id, 'card.x');
});

test('写卡：模型两次都失败 → 规则模板卡（仍是合规 TCK 包）；用户文本中的敏感词被净化', async () => {
  const llm = stub({ content: 'oops' });
  const nasty = [{ id: 'f', kind: 'qa', text: 'constructor javascript:alert(1) 发票' }];
  const r = await writeTckCard({ topic: { title: '测试', factIds: ['f'] }, facts: nasty, id: 'card.t', llm });
  assert.equal(r.ok, true, JSON.stringify(r.errors)); assert.equal(r.basis, 'template');
  assert.doesNotMatch(templateSource({ topic: { title: 't' }, facts: nasty }), /constructor|javascript:/);
  assert.equal(sanitizeText('a__proto__b'), 'ab');
});

test('编排：选题 → 并行写卡，返回卡片包与依据', async () => {
  const llm = stub((a) => a.json
    ? { content: JSON.stringify({ topics: [{ title: '报销抬头还没定', why: '周五截止', factIds: ['conv:c1:m1'] }] }) }
    : { content: '```tsx\n' + SAMPLE + '\n```' });
  const r = await generateTckCards({ facts, feedItems, llm, selectTopics: selectCardTopics });
  assert.equal(r.topicBasis, 'model'); assert.equal(r.cards.length, 1);
  assert.equal(r.cards[0].ok, true); assert.equal(r.cards[0].hash.length, 64);
});

test('计费：每次模型调用新建派发并结算（重写不复用同一派发）', async () => {
  const bad = '```tsx\nexport default function C(){ window.x=1; return null }\n```';
  const llm = stub({ content: bad }, { content: '```tsx\n' + SAMPLE + '\n```' });
  const made = []; const dispatchFor = (phase) => { const d = { phase, finished: 0, finish() { this.finished++; } }; made.push(d); return d; };
  const r = await writeTckCard({ topic: { title: 't', factIds: ['conv:c1:m1'] }, facts, id: 'card.x', llm, dispatchFor });
  assert.equal(r.ok, true);
  assert.deepEqual(made.map((d) => d.phase), ['card:1', 'card:2']);
  assert.ok(made.every((d) => d.finished === 1));
  assert.notEqual(llm.calls[0].dispatch, llm.calls[1].dispatch);
});
