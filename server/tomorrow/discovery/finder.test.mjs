// 照见发现引擎验收（五条规则 + 红线）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCandidates } from './finder.js';

const mk = (over = {}) => ({
  event_id: 'evt-' + Math.random().toString(36).slice(2, 10),
  recorded_at: new Date(Date.now() - 86400000).toISOString(),
  identity_key: '主题|',
  channel: 'memory',
  ...over,
});

test('R1 重复：7 天 ≥3 次同主题 → repeat 候选（懂你）', () => {
  const events = [mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' })];
  const out = findCandidates({ events, actor: 'u1' });
  assert.ok(out.some((c) => c.kind === 'repeat' && c.category === 'understand'));
});

test('R1 重复：同一人物不同句子也聚合（聚合键=人物段）', () => {
  const events = [
    mk({ identity_key: '和王总开会|王总|task', topicKey: '和王总开会' }),
    mk({ identity_key: '和王总确认安排|王总|task', topicKey: '和王总确认安排' }),
    mk({ identity_key: '和王总同步进展|王总|task', topicKey: '和王总同步进展' }),
  ];
  const out = findCandidates({ events, actor: 'u1' });
  const rep = out.find((c) => c.kind === 'repeat');
  assert.ok(rep, '应有 repeat 候选');
  assert.ok(rep.text.includes('王总'));
});

test('R2 拉扯：taboo supersedes memory → tug 候选（助你）', () => {
  const mem = mk({ event_id: 'evt-mem', channel: 'memory', text: '我喜欢奶茶' });
  const taboo = mk({ event_id: 'evt-taboo', channel: 'taboo', supersedes: 'evt-mem', text: '别再提奶茶', identity_key: '奶茶|' });
  const out = findCandidates({ events: [mem, taboo], actor: 'u1' });
  const tug = out.find((c) => c.kind === 'tug');
  assert.ok(tug, '应有拉扯候选');
  assert.equal(tug.category, 'help');
  assert.ok(tug.text.includes('改主意了'));
});

test('R3 变化：同 identity_key 多条 → change 候选', () => {
  const a = mk({ identity_key: '偏好|咖啡' });
  const b = mk({ identity_key: '偏好|咖啡' });
  const out = findCandidates({ events: [a, b], actor: 'u1' });
  assert.ok(out.some((c) => c.kind === 'change'));
});

test('R4 空白：记忆主题 30 天无事件 → gap 候选（延续你）', () => {
  const old = mk({ identity_key: '旧主题|', recorded_at: new Date(Date.now() - 40 * 86400000).toISOString() });
  const facts = [{ theme: '旧主题', text: 'x' }];
  const out = findCandidates({ events: [old], facts, actor: 'u1' });
  assert.ok(out.some((c) => c.kind === 'gap' && c.category === 'continue'));
});

test('R5 升档：mid 档同人物 7 天 ≥3 条 → 升档候选（kind=change, category=achieve）', () => {
  const events = [
    mk({ identity_key: '孩子上学|王总|task', depth: 'mid' }),
    mk({ identity_key: '孩子报班|王总|task', depth: 'mid' }),
    mk({ identity_key: '孩子比赛|王总|task', depth: 'mid' }),
  ];
  const out = findCandidates({ events, actor: 'u1' });
  const esc = out.find((c) => c.kind === 'change' && c.category === 'achieve');
  assert.ok(esc, '应有升档候选');
  assert.ok(esc.text.includes('王总'));
  assert.ok(esc.text.includes('长期关心'));
  assert.equal(esc.basis.length, 3);
});

test('红线：文案是推断口吻，无确定语气/评分', () => {
  const events = [mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' })];
  const out = findCandidates({ events, actor: 'u1' });
  const json = JSON.stringify(out);
  assert.ok(!json.includes('你一定'));
  assert.ok(!json.includes('你喜欢'));
  assert.ok(!json.includes('评分'));
});

test('上限 10 条', () => {
  const events = [];
  for (let i = 0; i < 20; i++) {
    events.push(mk({ identity_key: 't' + (i % 5) + '|', topicKey: 't' + (i % 5) }));
  }
  const out = findCandidates({ events, actor: 'u1' });
  assert.ok(out.length <= 10);
});
