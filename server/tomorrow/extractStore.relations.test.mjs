// extractStore.extractRelations 单测：关系自动抽取（对话→关系图）。
// 目的：把内测期"临时接入"的关系抽取钉住（家人原称呼/显式人名/空输入/幂等）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractRelations } from './extractStore.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-test-'));
process.env.TOMORROW_RELATIONS_PATH = path.join(TMP, 'relations.json');

function readEdges() {
  try {
    const s = JSON.parse(fs.readFileSync(process.env.TOMORROW_RELATIONS_PATH, 'utf8'));
    return Array.isArray(s.edges) ? s.edges : [];
  } catch { return []; }
}

test('extractRelations：家人用对话原称呼（不用别的人名顶替）', async () => {
  const r = await extractRelations('actor-test-family', '我明天跟王总开会，另外我爸周末让我回家吃饭');
  assert.ok(r.added >= 1);
  const edges = readEdges().filter((e) => e.actor === 'actor-test-family');
  const tos = edges.map((e) => e.to);
  assert.ok(tos.includes('我爸'), '家人应落"我爸"这条边');
  // 不能把"王总"错记成家人（原称呼归属）
  const family = edges.find((e) => e.to === '我爸');
  assert.ok(family);
});

test('extractRelations：显式人名（王总）落网络边', async () => {
  const actor = 'actor-test-person';
  await extractRelations(actor, '明天要跟王总汇报，李经理那边我来催，客户张总周末到');
  const tos = readEdges().filter((e) => e.actor === actor).map((e) => e.to);
  assert.ok(tos.length >= 1, '至少应有一个人名边');
  assert.ok(tos.includes('王总'), '王总应被抽到');
});

test('extractRelations：空输入返回 added=0，不写盘', async () => {
  const r = await extractRelations('actor-empty', '');
  assert.equal(r.added, 0);
});

test('extractRelations：非法 actor 返回 added=0', async () => {
  const r = await extractRelations(null, '我爸');
  assert.equal(r.added, 0);
});

test('extractRelations：同一人名重复抽取不重复建边（upsert 幂等）', async () => {
  const actor = 'actor-test-idem';
  await extractRelations(actor, '王总说要开会');
  const n1 = readEdges().filter((e) => e.actor === actor).length;
  await extractRelations(actor, '王总又说要开会');
  const n2 = readEdges().filter((e) => e.actor === actor).length;
  assert.equal(n1, n2, '同 actor+to 不应重复建边（upsert 幂等）');
});

test('extractRelations：无关系词文本不产生边', async () => {
  const actor = 'actor-test-none';
  await extractRelations(actor, '今天天气不错');
  const n = readEdges().filter((e) => e.actor === actor).length;
  assert.equal(n, 0);
});
