// KG-03 同人节点合并单测（读时并查集）：借 Graphiti dedup_helpers 四段式的前两段
// （exact 归一 + 唯一亲属称谓别名桥），弃模糊/LLM 消歧。存储不动，只派生展示/1 跳视图。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personEntities, personNodes, originOf, kinKey, normalizeName, UNIQUE_KIN, KIN_SYNONYMS } from './personEntity.js';

const edge = (over = {}) => ({ from: '我', to: '王丽', kind: 'fact', depth: 'core', strength: 1, updatedAt: 100, ...over });

test('KG-03：别名桥——规则版"老婆" vs 模型版"王丽（老婆）"并成一个人，展示名取真人名', () => {
  const entities = personEntities([edge({ to: '老婆', strength: 2 }), edge({ to: '王丽', label: '老婆' })]);
  assert.equal(entities.length, 1);
  assert.equal(entities[0].name, '王丽');
  assert.ok(entities[0].aliases.includes('老婆'), 'aliases 含老婆');
  assert.equal(entities[0].strength, 3, 'strength 相加');
});

test('KG-03：亲属同义归一一组（我妈 / 妈妈 / 老妈 / 母亲 不拆成四个人）', () => {
  const entities = personEntities([edge({ to: '我妈' }), edge({ to: '妈妈' }), edge({ to: '老妈' })]);
  assert.equal(entities.length, 1);
  assert.equal(kinKey('我妈'), '妈妈');
  assert.equal(kinKey('老妈'), '妈妈');
  assert.equal(kinKey('媳妇'), '老婆');
});

test('KG-03：泛称不当桥——两个"同事"仍是两个人（否则所有同事并成一个人）', () => {
  const entities = personEntities([edge({ to: '小周', label: '同事' }), edge({ to: '小李', label: '同事' })]);
  assert.equal(entities.length, 2);
  assert.deepEqual(entities.map((e) => e.name).sort(), ['小周', '小李']);
});

test('KG-03：同一人不同 depth 合成一行，depth 取最亲、strength 相加', () => {
  const entities = personEntities([edge({ to: '王总', depth: 'core', strength: 2 }), edge({ to: '王总', depth: 'peripheral', strength: 3 })]);
  assert.equal(entities.length, 1);
  assert.equal(entities[0].depth, 'core');
  assert.equal(entities[0].strength, 5);
});

test('KG-03：非本人起点的边不参与（关系页手动建的主题/地点节点不当人）', () => {
  assert.deepEqual(personEntities([edge({ from: '爸爸', to: '小周' })]), []);
  assert.deepEqual(personEntities([edge({ from: '别人', to: '工作' })]), []);
  assert.deepEqual(personEntities([]), []);
});

test('KG-03：规则版边（from=actor）与模型版边（from=我）一起参与合并', () => {
  const entities = personEntities([edge({ from: 'u1', to: '我妈', depth: 'core' }), edge({ from: '我', to: '王丽', label: '老婆' }), edge({ from: 'u1', to: '老婆' })], 'u1');
  assert.deepEqual(entities.map((e) => e.name), ['我妈', '王丽']);
  assert.ok(entities[1].aliases.includes('老婆'));
});

test('KG-03：originOf 老边来源推断（我→model / actor→rule / 其余→manual）', () => {
  assert.equal(originOf(edge({ from: '我' }), 'u1'), 'model');
  assert.equal(originOf(edge({ from: 'u1' }), 'u1'), 'rule');
  assert.equal(originOf(edge({ from: '爸爸' }), 'u1'), 'manual');
});

test('KG-03：实体键稳定（同一组边顺序变化不改变 key）且 1 跳节点带 entityKey/edgeIds', () => {
  const a = personEntities([edge({ id: 'e1', to: '老婆' }), edge({ id: 'e2', to: '王丽', label: '老婆' })]);
  const b = personEntities([edge({ id: 'e2', to: '王丽', label: '老婆' }), edge({ id: 'e1', to: '老婆' })]);
  assert.equal(a.length, 1);
  assert.equal(a[0].key, b[0].key, '同组 key 稳定');
  const nodes = personNodes([edge({ id: 'e1', to: '老婆' }), edge({ id: 'e2', to: '王丽', label: '老婆' })]);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].entityKey, a[0].key);
  assert.deepEqual(nodes[0].edgeIds, ['e1', 'e2']);
  assert.equal(nodes[0].name, '王丽');
  assert.ok(nodes[0].aliases.includes('老婆'));
});

test('KG-03：唯一亲属称谓白名单与同义词表不再散落在抽取文件里', () => {
  assert.ok(UNIQUE_KIN.has('老婆'));
  assert.ok(UNIQUE_KIN.has('妈妈'));
  assert.ok(!UNIQUE_KIN.has('同事'), '泛称不在白名单');
  assert.ok(Array.isArray(KIN_SYNONYMS) && KIN_SYNONYMS.length > 0);
  assert.equal(normalizeName(' 王 丽 '), '王丽');
});
