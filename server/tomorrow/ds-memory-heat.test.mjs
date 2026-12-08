// ② 热度测试：检索命中→内存计数→批量落盘（读路径不实时写盘）+ 热度排序乘数（越用越前）。
// 覆盖：挂账可观测、flushHeat 落盘、写事务搭车、批量阈值自动落盘、排序乘数、FTS digest 不含热度、失效输入不写盘。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createMemoryStore, memorySearchStatus} from './memory.js';
import {heatRegistryStatus, heatFactor, HEAT_DEFAULTS} from './memory/heat.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-heat-'));
  return { dir, filePath: path.join(dir, 'memory.json') };
}
const rawState = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const texts = items => items.map(f => f.text);

test('热度乘数：heat=0 恒 1（不影响既有排序），随命中数单调上升', () => {
  assert.equal(heatFactor(0), 1);
  const a = heatFactor(1), b = heatFactor(5), c = heatFactor(100);
  assert.ok(b > a, 'heat=5 应大于 heat=1');
  assert.ok(c > b, 'heat=100 应大于 heat=5');
  assert.ok(c < 1 + HEAT_DEFAULTS.boostWeight * Math.log1p(101), '乘数上限受 ln(1+heat) 约束');
});

test('检索命中只挂内存账：search 后 memory.json 不变（读路径纯净），挂账计数可观测', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '北京天气', scope: 'global'});
  store.save('a', {text: '上海天气', scope: 'global'});
  const before = fs.readFileSync(filePath, 'utf8');
  const r = store.search({actor: 'a', scope: 'global', q: '北京'});
  assert.equal(r.ok, true);
  assert.equal(texts(r.items)[0], '北京天气');
  assert.equal(fs.readFileSync(filePath, 'utf8'), before, 'search 不得实时写盘（读路径纯净）');
  assert.equal(heatRegistryStatus(filePath).pending, 1, '仅命中者挂账，最近兜底者不算命中');
});

test('批量落盘：flushHeat 合并挂账到 fact.heat，另一实例读回可见；两次命中则 heat=2', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  const first = store.save('a', {text: '北京天气', scope: 'global'}).fact;
  store.save('a', {text: '北京出差', scope: 'global'});
  store.search({actor: 'a', scope: 'global', q: '天气'}); // 命中：北京天气 +1
  store.search({actor: 'a', scope: 'global', q: '北京'}); // 命中：两条各 +1
  assert.equal(heatRegistryStatus(filePath).pending, 3);
  const flushed = store.flushHeat();
  assert.equal(flushed.ok, true);
  assert.equal(flushed.applied, 3);
  const other = createMemoryStore({filePath});
  const listed = other.list({actor: 'a', scope: 'global'}).items;
  assert.equal(listed.find(x => x.factId === first.factId).heat, 2);
  assert.equal(listed.find(x => x.text === '北京出差').heat, 1);
  assert.equal(heatRegistryStatus(filePath).pending, 0);
});

test('热度排序乘数：同等 IDF 命中时，命中多的排前（越用越前），落盘前后口径一致', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  const hot = store.save('a', {text: '常查北京', scope: 'global'}).fact;
  const cold = store.save('a', {text: '少查北京', scope: 'global'}).fact;
  store.save('a', {text: '无关咖啡', scope: 'global'}); // N=3：df(北京)=2 → 两条同分
  for (let i = 0; i < 3; i += 1) store.search({actor: 'a', scope: 'global', q: '常查'}); // 仅 hot 命中 ×3
  const before = store.search({actor: 'a', scope: 'global', q: '北京'}).items.map(x => x.factId);
  assert.equal(before[0], hot.factId, '挂账热度同样参与排序');
  assert.equal(before[1], cold.factId);
  store.flushHeat();
  const after = store.search({actor: 'a', scope: 'global', q: '北京'}).items.map(x => x.factId);
  assert.equal(after[0], hot.factId, '落盘后新检索仍越用越前');
  assert.equal(after[1], cold.factId);
});

test('写事务搭车合并：search 后任一次写事务把挂账热度一并落盘', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '北京天气', scope: 'global'});
  store.save('a', {text: '咖啡', scope: 'global'});
  store.search({actor: 'a', scope: 'global', q: '北京'});
  assert.equal(rawState(filePath).facts.find(f => f.text === '北京天气').heat, 0, '未达阈值不落盘（挂账只在内存）');
  assert.equal(heatRegistryStatus(filePath).pending, 1);
  store.save('a', {text: '茶', scope: 'global'});
  assert.equal(rawState(filePath).facts.find(f => f.text === '北京天气').heat, 1, '写事务搭车合并');
  assert.equal(heatRegistryStatus(filePath).pending, 0);
});

test('批量阈值触发自动落盘（fail-soft）：超过 flushAfterHits 后 search 自己落盘', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath, heat: {flushAfterHits: 2, flushAfterMs: 60_000}});
  store.save('a', {text: '北京天气', scope: 'global'});
  store.save('a', {text: '上海天气', scope: 'global'});
  store.search({actor: 'a', scope: 'global', q: '北京'}); // 第 1 次命中
  assert.equal(rawState(filePath).facts.find(f => f.text === '北京天气').heat, 0, '未达阈值不落盘（挂账只在内存）');
  store.search({actor: 'a', scope: 'global', q: '上海'}); // 第 2 次命中 → 触发批量落盘
  assert.equal(rawState(filePath).facts.find(f => f.text === '北京天气').heat, 1);
  assert.equal(rawState(filePath).facts.find(f => f.text === '上海天气').heat, 1);
  assert.equal(heatRegistryStatus(filePath).pending, 0);
});

test('FTS digest 不含热度：落盘后索引 digest 不变（热度只影响排序，不触发索引重建）', t => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '北京天气', scope: 'global'});
  store.search({actor: 'a', scope: 'global', q: '北京'});
  const before = memorySearchStatus({filePath});
  if (!before.available) return t.skip('FTS5 不可用，跳过 digest 断言');
  store.flushHeat();
  const after = memorySearchStatus({filePath});
  assert.equal(after.docs, before.docs);
  assert.equal(after.digest, before.digest, 'digest 只含 factId/version/text/title');
});

test('search 失效输入不挂账、不写任何文件', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  assert.equal(store.search({actor: 'a', scope: 'global', q: '   '}).ok, false);
  assert.equal(heatRegistryStatus(filePath).pending, 0);
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(fs.existsSync(filePath + '.fts.sqlite'), false);
});
