// P0 记忆检索升级测试：FTS5 全文检索 + nanoMuse IDF（中文 bigram）排序。
// 覆盖：分词、IDF 排序与关键词命中准确率、整句命中加分、匹配优先/最近兜底、
//       FTS5 与线性扫结果一致性、digest 惰性重建、隔离口径、fallback 与失败封闭。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createMemoryStore, tokenizeCjkBigrams, memorySearchStatus} from './memory.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-fts-'));
  return { dir, filePath: path.join(dir, 'memory.json') };
}
const texts = items => items.map(f => f.text);
const ftsReady = filePath => memorySearchStatus({filePath}).available;

test('分词：中文连续段逐字 bigram + 字母数字词（nanoMuse tokenize 口径）', () => {
  assert.deepEqual(tokenizeCjkBigrams('今天天气很好'), ['今天', '天天', '天气', '气很', '很好']);
  assert.deepEqual(tokenizeCjkBigrams('我在北京 3d 打印'), ['我在', '在北', '北京', '3d', '打印']);
  assert.deepEqual(tokenizeCjkBigrams('我'), ['我']); // 单字中文段自成 token
  assert.deepEqual(tokenizeCjkBigrams('Hello, World! 2026'), ['hello', 'world', '2026']);
  assert.deepEqual(tokenizeCjkBigrams(''), []);
});

test('关键词命中排序（准确率提升）：含关键词的记忆全部排在前，双关键词加权更靠前', t => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '我住在北京海淀', scope: 'global'});
  store.save('a', {text: '北京今天天气很好', scope: 'global'});
  store.save('a', {text: '周末计划去爬山', scope: 'global'}); // 不含关键词
  store.save('a', {text: '天气', scope: 'global'});
  store.save('a', {text: '北京', scope: 'global'});
  if (!ftsReady(filePath)) return t.skip('FTS5 不可用，跳过引擎断言');
  const r = store.search({actor: 'a', scope: 'global', q: '北京 天气'});
  assert.equal(r.ok, true);
  assert.equal(r.engine, 'fts5');
  assert.equal(r.items.length, 5);
  assert.ok(r.items.every(f => f.factId && typeof f.text === 'string')); // 与 list 同形状：完整 fact 对象
  // 双关键词命中（IDF 合计更高）第一；含词记忆全部先于不含词记忆
  assert.equal(texts(r.items)[0], '北京今天天气很好');
  assert.deepEqual(new Set(texts(r.items).slice(1, 4)), new Set(['我住在北京海淀', '天气', '北京']));
  assert.equal(texts(r.items).at(-1), '周末计划去爬山');
});

test('IDF 权重：稀有词权重高于常见词（Σlog(N/df)）', t => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '天气 天气 天气', scope: 'global'});
  store.save('a', {text: '今天去了什刹海看天气', scope: 'global'});
  if (!ftsReady(filePath)) return t.skip('FTS5 不可用，跳过引擎断言');
  const r = store.search({actor: 'a', scope: 'global', q: '什刹海 天气'});
  assert.equal(r.engine, 'fts5');
  assert.equal(texts(r.items)[0], '今天去了什刹海看天气'); // 稀有词「什刹」胜出
});

test('整句命中加分：完整短语命中的记忆排最前', t => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '明天要开会，讨论预算', scope: 'global'});
  store.save('a', {text: '后天开会，明天放假', scope: 'global'});
  store.save('a', {text: '明天开会', scope: 'global'}); // 完整短语命中
  if (!ftsReady(filePath)) return t.skip('FTS5 不可用，跳过引擎断言');
  const r = store.search({actor: 'a', scope: 'global', q: '明天开会'});
  assert.equal(r.engine, 'fts5');
  assert.equal(texts(r.items)[0], '明天开会');
});

test('匹配优先、最近兜底：无命中时按最近更新返回，limit 截断生效', () => {
  const { filePath } = setup();
  let clock = 1000;
  const store = createMemoryStore({filePath, now: () => clock});
  store.save('a', {text: '第一件事', scope: 'global'}); clock += 1000;
  store.save('a', {text: '第二件事', scope: 'global'}); clock += 1000;
  store.save('a', {text: '第三件事', scope: 'global'});
  const all = store.search({actor: 'a', scope: 'global', q: '不存在的词xyz'});
  assert.deepEqual(texts(all.items), ['第三件事', '第二件事', '第一件事']); // 最近兜底
  const limited = store.search({actor: 'a', scope: 'global', q: '不存在的词xyz', limit: 2});
  assert.equal(limited.items.length, 2);
  assert.equal(texts(limited.items)[0], '第三件事');
});

test('FTS5 与线性扫 fallback 结果完全一致（仅 engine 标记不同）', t => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  const scanStore = createMemoryStore({filePath, fts: false});
  for (const text of ['今天天气很好', '明天天气不好', '昨天爬山天气不错', '我喜欢喝咖啡', '咖啡因让我睡不着', '好天气去爬山']) {
    store.save('a', {text, scope: 'global'});
  }
  if (!ftsReady(filePath)) return t.skip('FTS5 不可用，跳过引擎断言');
  for (const q of ['天气', '爬山 天气', '咖啡', '好天气', '不存在的词xyz']) {
    const a = store.search({actor: 'a', scope: 'global', q});
    const b = scanStore.search({actor: 'a', scope: 'global', q});
    assert.equal(a.engine, 'fts5', 'q=' + q);
    assert.equal(b.engine, 'scan', 'q=' + q);
    assert.deepEqual(a.items.map(f => f.factId), b.items.map(f => f.factId), '排序不一致 q=' + q);
  }
});

test('索引按 digest 惰性重建：新增/删除事实都被检索到，索引条数同步', t => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: '北京天气', scope: 'global'});
  const r1 = store.search({actor: 'a', scope: 'global', q: '天气'});
  assert.equal(r1.items.length, 1);
  const before = memorySearchStatus({filePath});
  assert.equal(before.available, true);
  assert.equal(before.docs, 1);
  store.save('a', {text: '上海天气', scope: 'global'});
  const r2 = store.search({actor: 'a', scope: 'global', q: '上海'});
  assert.equal(texts(r2.items)[0], '上海天气');
  assert.equal(memorySearchStatus({filePath}).docs, 2);
  const f = r2.items[0];
  assert.equal(store.remove('a', f.factId, f.version).ok, true);
  const r3 = store.search({actor: 'a', scope: 'global', q: '上海'});
  assert.equal(r3.items.every(x => !x.text.includes('上海')), true); // 已删事实不再命中
  assert.equal(texts(r3.items)[0], '北京天气'); // 无命中时最近兜底
  assert.equal(memorySearchStatus({filePath}).docs, 1);
  if (!ftsReady(filePath)) return t.skip('FTS5 不可用，跳过引擎断言');
  assert.equal(r2.engine, 'fts5');
});

test('检索隔离：只返回本 actor 本 scope 的可见集（与 list 同口径）', t => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: 'a 的天气记忆', scope: 'global'});
  store.save('a', {text: 'a 的任务天气', scope: 'task', taskId: 't1'});
  store.save('b', {text: 'b 的天气记忆', scope: 'global'});
  if (!ftsReady(filePath)) return t.skip('FTS5 不可用，跳过引擎断言');
  const r = store.search({actor: 'a', scope: 'global', q: '天气'});
  assert.deepEqual(texts(r.items), ['a 的天气记忆']);
});

test('既有 list 读路径不变，且 list/get 永不创建 FTS5 索引', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  store.save('a', {text: 'hello', scope: 'global'});
  const r = store.list({actor: 'a', scope: 'global'});
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].text, 'hello');
  assert.equal(fs.existsSync(filePath + '.fts.sqlite'), false);
});

test('search 无效输入 fail closed，且不写任何文件', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  assert.equal(store.search({actor: 'a'}).ok, false); // 缺 scope
  assert.equal(store.search({actor: 'a', scope: 'global'}).ok, false); // 缺 q
  assert.equal(store.search({actor: 'a', scope: 'global', q: '   '}).ok, false);
  assert.equal(store.search({actor: 'a', scope: 'global', q: 'x', limit: 0}).ok, false);
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(fs.existsSync(filePath + '.fts.sqlite'), false);
});

test('MEMORY_FTS=0 显式退线性扫（engine:scan，排序仍正确）', () => {
  const previous = process.env.MEMORY_FTS;
  process.env.MEMORY_FTS = '0';
  try {
    const { filePath } = setup();
    const store = createMemoryStore({filePath});
    store.save('a', {text: '北京天气', scope: 'global'});
    store.save('a', {text: '上海天气', scope: 'global'});
    const r = store.search({actor: 'a', scope: 'global', q: '北京'});
    assert.equal(r.engine, 'scan');
    assert.equal(texts(r.items)[0], '北京天气');
    assert.equal(fs.existsSync(filePath + '.fts.sqlite'), false); // 禁用时不建索引
  } finally {
    if (previous === undefined) delete process.env.MEMORY_FTS;
    else process.env.MEMORY_FTS = previous;
  }
});

test('损坏的 memory.json：search 与 list 同口径 storage_error', () => {
  const { filePath } = setup();
  fs.writeFileSync(filePath, 'broken');
  const store = createMemoryStore({filePath});
  assert.equal(store.search({actor: 'a', scope: 'global', q: 'x'}).code, 'storage_error');
});
