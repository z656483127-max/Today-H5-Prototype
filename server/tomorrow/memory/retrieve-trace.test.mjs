// KG-04 1 跳埋点（retrieve 侧）：命中项带 reason、R1b 命中带 trace（实体/别名/边/事实）、byReason 计数、hopHit。
// 只做可解释埋点，不改检索行为（命中集合与旧版一致）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retrieveMemory } from './retrieve.js';

const facts = [
  { factId: 'f1', text: '王丽喜欢郁金香' },
  { factId: 'f2', text: '我喜欢跑步' },
  { factId: 'f3', text: '妈妈血压偏高' },
];

test('KG-04：R1b 命中 → reason + trace（entity/aliasHit/edgeIds/factIds/hop）+ hopHit', () => {
  const nodes = [{ name: '王丽', aliases: ['老婆', '媳妇'], entityKey: 'per-1', edgeIds: ['e1', 'e2'] }];
  const r = retrieveMemory({ facts, userText: '我老婆喜欢什么花', personNodes: nodes });
  assert.deepEqual(r.items.map((x) => x.factId), ['f1']);
  assert.equal(r.items[0].reason, 'R1-图谱关联人物');
  assert.equal(r.hopHit, true);
  assert.equal(r.trace.length, 1);
  assert.deepEqual(r.trace[0], {
    path: 'R1b', hop: 1, entity: '王丽', aliasHit: '老婆',
    edgeIds: ['e1', 'e2'], factIds: ['f1'],
  });
  assert.deepEqual(r.byReason, { 'R1-图谱关联人物': 1 });
});

test('KG-04：没提到人/没有人物节点 → 不记 trace，不误报 hopHit', () => {
  const quiet = retrieveMemory({ facts, userText: '今天天气怎么样' });
  assert.equal(quiet.hopHit, false);
  assert.deepEqual(quiet.trace, []);
  assert.deepEqual(quiet.byReason, {});
  const mentioned = retrieveMemory({ facts, userText: '我老婆喜欢什么花', personNodes: [] });
  assert.equal(mentioned.items.length, 0);
  assert.equal(mentioned.hopHit, false);
});

test('KG-04：aliasHit 记的是这条问句真正用到的那个叫法（名字/别名都认）', () => {
  const byName = retrieveMemory({ facts, userText: '王丽最近怎么样', personNodes: [{ name: '王丽', aliases: ['老婆'] }] });
  assert.equal(byName.trace[0].aliasHit, '王丽');
  const byAlias = retrieveMemory({ facts, userText: '我媳妇最近怎么样', personNodes: [{ name: '王丽', aliases: ['媳妇'] }] });
  assert.equal(byAlias.trace[0].aliasHit, '媳妇');
});

test('KG-04：R1 主题命中同样带 reason（byReason 可分辨是哪一路）', () => {
  const themed = [{ factId: 't1', text: '装修预算记了 8 万', theme: '装修' }];
  const r = retrieveMemory({ facts: themed, userText: '装修进展怎么样了' });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].reason, 'R1-命中主题/人物');
  assert.deepEqual(r.byReason, { 'R1-命中主题/人物': 1 });
});
