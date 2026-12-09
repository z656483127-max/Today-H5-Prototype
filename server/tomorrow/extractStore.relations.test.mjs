// extractStore.extractRelations 单测：关系自动抽取（对话→关系图）。
// 目的：把内测期"临时接入"的关系抽取钉住（家人原称呼/显式人名/空输入/幂等）；
// KG-06 增补：英文词/类别词/测试号拒绝并留痕、同人取最亲层级、规则版开关"关得掉"、测试号不写图。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractRelations } from './extractStore.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-test-'));
process.env.TOMORROW_RELATIONS_PATH = path.join(TMP, 'relations.json');
process.env.STORE_DATA_DIR = TMP; // relation-rejects.json 落 <STORE_DATA_DIR>（不新增环境键）
const ON = { TOMORROW_RELATION_EXTRACT: '1' };

function readEdges() {
  try {
    const s = JSON.parse(fs.readFileSync(process.env.TOMORROW_RELATIONS_PATH, 'utf8'));
    return Array.isArray(s.edges) ? s.edges : [];
  } catch { return []; }
}
function readRejects() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(TMP, 'relation-rejects.json'), 'utf8'));
    return Array.isArray(s.items) ? s.items : [];
  } catch { return []; }
}
const edgesOf = (actor) => readEdges().filter((e) => e.actor === actor);
const tosOf = (actor) => edgesOf(actor).map((e) => e.to);

test('extractRelations：家人用对话原称呼（不用别的人名顶替）', async () => {
  const r = await extractRelations('actor-test-family', '我明天跟王总开会，另外我爸周末让我回家吃饭', { env: ON });
  assert.ok(r.added >= 1);
  const edges = edgesOf('actor-test-family');
  const tos = edges.map((e) => e.to);
  assert.ok(tos.includes('我爸'), '家人应落"我爸"这条边');
  assert.ok(!tos.includes('business'), '不允许类别词当节点名');
  const family = edges.find((e) => e.to === '我爸');
  assert.ok(family);
  assert.equal(family.core ?? family.depth, 'core');
  assert.equal(family.origin, 'rule', '规则版边的来源=rule');
});

test('extractRelations：显式人名（王总/李经理/张总）落网络边', async () => {
  const actor = 'actor-test-person';
  await extractRelations(actor, '明天要跟王总汇报，李经理那边我来催，客户张总周末到', { env: ON });
  const tos = tosOf(actor);
  assert.ok(tos.length >= 1, '至少应有一个人名边');
  assert.ok(tos.includes('王总'), '王总应被抽到');
  assert.ok(tos.includes('李经理'), '李经理应被抽到');
  assert.ok(!tos.includes('客户'), '客户是类别词，不当节点名');
});

test('extractRelations：空输入返回 added=0，不写盘', async () => {
  const r = await extractRelations('actor-empty', '', { env: ON });
  assert.equal(r.added, 0);
});

test('extractRelations：非法 actor 返回 added=0', async () => {
  const r = await extractRelations(null, '我爸', { env: ON });
  assert.equal(r.added, 0);
});

test('extractRelations：同一人名重复抽取不重复建边（upsert 幂等）', async () => {
  const actor = 'actor-test-idem';
  await extractRelations(actor, '王总说要开会', { env: ON });
  const n1 = edgesOf(actor).length;
  await extractRelations(actor, '王总又说要开会', { env: ON });
  const n2 = edgesOf(actor).length;
  assert.equal(n1, n2, '同 actor+to 不应重复建边（upsert 幂等）');
});

test('extractRelations：无关系词文本不产生边', async () => {
  const actor = 'actor-test-none';
  await extractRelations(actor, '今天天气不错', { env: ON });
  assert.equal(edgesOf(actor).length, 0);
});

// ---------- KG-06 降噪 ----------
test('KG-06：英文单词不当人名（Rust），拒绝原因可见（english）', async () => {
  const actor = 'actor-test-english';
  const r = await extractRelations(actor, 'Rust 是一门语言', { env: ON });
  assert.equal(r.added, 0, '不建边');
  assert.equal(edgesOf(actor).length, 0);
  const reject = readRejects().find((x) => x.actor === actor && x.to === 'Rust');
  assert.ok(reject, '被拒候选留痕');
  assert.equal(reject.reason, 'english');
});

test('KG-06：类别词不当节点名（客户/同事），拒绝原因可见（category）', async () => {
  const actor = 'actor-test-category';
  await extractRelations(actor, '客户要涨价', { env: ON });
  assert.equal(edgesOf(actor).length, 0);
  const reject = readRejects().find((x) => x.actor === actor && x.reason === 'category');
  assert.ok(reject, '类别候选留痕');
  assert.equal(reject.to, '客户');
  assert.equal(reject.category, 'business');
});

test('KG-06：同一次抽取内同人取最亲层级（王总只一条 core，不出现 core+peripheral 两条）', async () => {
  const actor = 'actor-test-deepest';
  await extractRelations(actor, '老板王总说明天开会，王总也说可以', { env: ON });
  const edges = edgesOf(actor).filter((e) => e.to === '王总');
  assert.equal(edges.length, 1, '王总只有一条边');
  assert.equal(edges[0].depth, 'core', '取最亲层级');
});

test('KG-06：家人与显式人名共存（我爸 + 李经理各一条，回归）', async () => {
  const actor = 'actor-test-mixed';
  await extractRelations(actor, '我爸周末来，李经理也来', { env: ON });
  const tos = tosOf(actor);
  assert.ok(tos.includes('我爸'));
  assert.ok(tos.includes('李经理'));
  // 我爸是家人原称呼（core），李经理按称谓走 peripheral
  assert.equal(edgesOf(actor).find((e) => e.to === '我爸').depth, 'core');
  assert.equal(edgesOf(actor).find((e) => e.to === '李经理').depth, 'peripheral');
});

test('KG-06：规则版"关得掉"——开关未配置/为 0 时不写边', async () => {
  const actor = 'actor-test-switch';
  const off = await extractRelations(actor, '我老婆王丽下周生日', { env: {} });
  assert.equal(off.added, 0);
  assert.equal(off.skipped, 'switch_off');
  assert.equal(edgesOf(actor).length, 0);
  const zero = await extractRelations(actor, '我老婆王丽下周生日', { env: { TOMORROW_RELATION_EXTRACT: '0' } });
  assert.equal(zero.skipped, 'switch_off', '显式 0 也不写');
  assert.equal(edgesOf(actor).length, 0);
});

test('KG-06：测试号 own-test-* 不写关系图（P0-B 洗掉的那类噪声不再新增）', async () => {
  const r = await extractRelations('own-test-001', '我老婆王丽下周生日', { env: ON });
  assert.equal(r.added, 0);
  assert.equal(r.skipped, 'test_actor');
  assert.equal(edgesOf('own-test-001').length, 0);
});
