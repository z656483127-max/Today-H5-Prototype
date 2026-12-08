// ⑤ RRF 融合测试：融合层只消费排名 + relationGraph 第二分路 + 向量分路权重 0 退化（不引 embedding）。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createMemoryStore} from './memory.js';
import {createRelationStore} from './relationGraph.js';
import {rrfFuse, rrfScoreOf, rankByRelation, relationRelevanceOf, RRF_WEIGHTS, RRF_K} from './memory/fusion.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-fusion-'));
  return { dir, filePath: path.join(dir, 'memory.json'), relationsPath: path.join(dir, 'relations.json') };
}

test('RRF 只消费排名：权重 0 分路零贡献；名次相同分数相同；名次靠前贡献更大', () => {
  assert.deepEqual(RRF_WEIGHTS, { text: 1, relation: 1, vector: 0 });
  assert.equal(rrfScoreOf(RRF_WEIGHTS, { vector: 1 }), 0, '向量分路权重 0 → 零贡献（无 embedding 依赖）');
  assert.equal(rrfScoreOf({text: 1}, { text: 1 }), 1 / (RRF_K + 1));
  assert.equal(rrfScoreOf({text: 1}, { text: 1 }), rrfScoreOf({text: 1}, { text: 1 }), '同排名恒同分（与原始分数无关）');
  assert.ok(rrfScoreOf({text: 1}, { text: 1 }) > rrfScoreOf({text: 1}, { text: 2 }));
});

test('rrfFuse 融合两支排名：双路命中排最前，只在文本分路的次之，只关系分路的也能进榜', () => {
  const a = {factId: 'a'}, b = {factId: 'b'}, c = {factId: 'c'};
  const fused = rrfFuse([
    { id: 'text', items: [a, b, c] },
    { id: 'relation', items: [a] },
  ], { weights: RRF_WEIGHTS });
  assert.deepEqual(fused.map(x => x.factId), ['a', 'b', 'c']);
  const swapped = rrfFuse([
    { id: 'text', items: [c, a, b] },
    { id: 'relation', items: [b] },
  ], { weights: RRF_WEIGHTS });
  // b：relation 第1 + text 第3；c：text 第1；a：text 第2 → b > c > a
  assert.deepEqual(swapped.map(x => x.factId), ['b', 'c', 'a']);
});

test('relation 分路：query 提到边的一端、fact 主题键是另一端 → 相关度 = 强度×深度权重；不相关不进分路', () => {
  const fact = {factId: 'f1', theme: '工作', domain: null, subjectRef: null};
  const edges = [
    {from: '我', to: '工作', kind: 'fact', depth: 'core', strength: 2},
    {from: '张三', to: '工作', kind: 'intent', depth: 'peripheral', strength: 4},
    {from: '李四', to: '旅行', kind: 'fact', depth: 'core', strength: 1},
  ];
  assert.equal(relationRelevanceOf(fact, '张三最近怎么样', edges), 2, '4 × peripheral(0.5)');
  assert.equal(relationRelevanceOf(fact, '李四最近怎么样', edges), 0, '工作与李四/旅行无边');
  const order = rankByRelation([{factId: 'a', theme: '工作'}, {factId: 'b', theme: '旅行'}], '张三', edges);
  assert.deepEqual(order.map(f => f.factId), ['a']);
});

test('search fuse：文本命中优先，关系分路把图相关事实提到未命中者之前；双路加持仍最前', () => {
  const { filePath, relationsPath } = setup();
  const relations = createRelationStore({filePath: relationsPath});
  assert.equal(relations.upsert('a', {from: '我', to: '工作', kind: 'fact', depth: 'core', strength: 1}).ok, true);
  assert.equal(relations.upsert('a', {from: '张三', to: '咖啡', kind: 'fact', depth: 'core', strength: 1}).ok, true);
  const store = createMemoryStore({filePath, relationStore: relations});
  store.save('a', {text: '工作很忙，老板催项目进度', scope: 'global'});
  store.save('a', {text: '喜欢喝美式咖啡', scope: 'global'});
  store.save('a', {text: '去过拉萨旅行', scope: 'global'});
  // 默认不融合：行为不变
  const plain = store.search({actor: 'a', scope: 'global', q: '项目'});
  assert.equal(plain.fuse, undefined);
  assert.ok(plain.items[0].text.includes('项目'));
  // 文本无命中（张三不在任何正文）：关系分路把「咖啡」相关事实提到最前
  const fused = store.search({actor: 'a', scope: 'global', q: '张三', fuse: true});
  assert.equal(fused.fuse.method, 'rrf');
  assert.equal(fused.fuse.k, RRF_K);
  assert.equal(fused.fuse.relationBranch, 1);
  assert.ok(fused.items[0].text.includes('咖啡'));
  // 文本命中 + 关系相关（我→工作）：双路加持仍最前
  const both = store.search({actor: 'a', scope: 'global', q: '项目 我', fuse: true});
  assert.ok(both.items[0].text.includes('项目'));
  assert.ok(both.items[0].text.includes('工作'));
});

test('fuse 降级：无关系库/无相关边 → 关系分路为空，结果与不融合一致', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '北京天气', scope: 'global'});
  store.save('a', {text: '上海天气', scope: 'global'});
  const fused = store.search({actor: 'a', scope: 'global', q: '北京', fuse: true});
  assert.equal(fused.fuse.relationBranch, 0);
  const plain = store.search({actor: 'a', scope: 'global', q: '北京'});
  assert.deepEqual(fused.items.map(f => f.factId), plain.items.map(f => f.factId));
});
