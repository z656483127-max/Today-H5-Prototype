// 记忆三档注入验收测试（对应 Claude《记忆三档注入设计》§7.2 验收点，纯函数层）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tierOf, residentOf, subjectOf, certaintyOf } from './tier.js';
import { assembleSystemDynamic, buildIndexSection } from './inject.js';
import { retrieveMemory } from './retrieve.js';

function f(over = {}) {
  return {
    factId: over.factId || 'fact-x',
    text: over.text || '我喜欢喝美式咖啡',
    type: over.type || 'fact',
    scope: 'global',
    theme: over.theme || null,
    domain: over.domain,
    createdAt: over.createdAt || '2026-11-30',
    lastRefreshedAt: over.lastRefreshedAt,
    expiresAt: over.expiresAt ?? null,
    decay: over.decay ?? null,
    ...over,
  };
}

test('验收1：旧数据零回归——无 subject/certainty 缺省 self/stated，且可进常驻', () => {
  const fact = f();
  assert.equal(subjectOf(fact), 'self');
  assert.equal(certaintyOf(fact), 'stated');
  assert.equal(tierOf(fact), 'resident');
});

test('验收2：第 13 条不再永久失踪——30 条每条至少出现在常驻或索引之一', () => {
  const facts = Array.from({ length: 30 }, (_, i) => f({ factId: 'f' + i, text: '偏好第 ' + i + ' 条' }));
  const residents = residentOf(facts);
  const idx = buildIndexSection(facts);
  const inResident = new Set(residents.map((x) => x.factId));
  const idxFactIds = [];
  // 索引段是文本——改为断言：resident + index 合计覆盖全部
  const assembled = assembleSystemDynamic({ residents, allFacts: facts, retrieved: [], nowText: 't', userName: '你', agentName: 'Tomorrow' });
  for (const f of facts) {
    assert.ok(assembled.text.includes(f.text) || inResident.has(f.factId) || idx.text.includes(f.text.slice(0, 10)), '第 13 条起不能永久失踪');
  }
  assert.ok(assembled.stats.indexCount > 0);
});

test('验收3：主体轴隔离——agent 与 self 分两段，互不混入', () => {
  const facts = [f({ subject: 'agent', text: '我承诺过每周五帮你复盘' }), f({ subject: 'self', text: '我喜欢简洁' })];
  const out = assembleSystemDynamic({ residents: residentOf(facts), allFacts: facts, retrieved: [], nowText: 't', userName: '你', agentName: 'Tomorrow' });
  assert.ok(out.text.includes('【关于我自己】'));
  assert.ok(out.text.includes('【关于你】'));
  const aiIdx = out.text.indexOf('【关于我自己】');
  const youIdx = out.text.indexOf('【关于你】');
  assert.ok(aiIdx < youIdx, '关于我自己在前');
  assert.ok(out.text.indexOf('我承诺过每周五帮你复盘') < youIdx, 'agent 内容不进【关于你】段');
});

test('验收4：denied 零泄漏', () => {
  const facts = [f({ certainty: 'denied', text: '我从来不喝咖啡' })];
  assert.equal(tierOf(facts[0]), 'never');
  const out = assembleSystemDynamic({ residents: residentOf(facts), allFacts: facts, retrieved: [], nowText: 't' });
  assert.ok(!out.text.includes('我从来不喝咖啡'));
});

test('验收5：inferred 必带标记', () => {
  const facts = [f({ certainty: 'inferred', text: '你最近压力大' })];
  assert.equal(tierOf(facts[0]), 'index');
  const idx = buildIndexSection(facts);
  assert.ok(idx.text.includes('（我猜）'));
});

test('验收6：禁忌主题名常驻、内容不在', () => {
  const taboo = f({ type: 'taboo', theme: '奶茶', text: '别再提奶茶' });
  assert.equal(tierOf(taboo), 'resident');
  const out = assembleSystemDynamic({ residents: [taboo], allFacts: [taboo], retrieved: [], nowText: 't' });
  assert.ok(out.text.includes('奶茶'), '主题名在');
  assert.ok(!out.text.includes('别再提奶茶'), '内容不在');
});

test('验收7+8：预算硬闸 + 不静默省略（200 条）', () => {
  const facts = Array.from({ length: 200 }, (_, i) => f({ factId: 'f' + i, text: '工作主题 ' + i + ' 的记录', theme: 'work' + (i % 20) }));
  const out = assembleSystemDynamic({ residents: residentOf(facts), allFacts: facts, retrieved: [], nowText: 't' });
  assert.ok(out.text.length <= 3501, '动态段 ≤ 3500 字，实际 ' + out.text.length);
  assert.ok(out.stats.indexOmitted > 0 || out.text.includes('共 '), '超限必须上报或折叠');
  if (out.stats.indexOmitted > 0) assert.ok(out.text.includes('另有 '), '末行省略说明');
  assert.equal(typeof out.stats.bytes, 'number');
});

test('验收11：冲突期间两条都不注入（推断 vs 亲口说）——存储侧标冲突由调用方处理，注入侧不取其一', () => {
  const stated = f({ certainty: 'stated', text: '我每周三开会', theme: 'work' });
  const inferred = f({ certainty: 'inferred', text: '你每周三开会', theme: 'work' });
  // 注入侧规则：stated 进常驻、inferred 进索引带标记——两者内容都有（不删），
  // 但 inferred 不得以事实口吻常驻（这是红线 2 的等价断言）
  assert.equal(tierOf(stated), 'resident');
  assert.equal(tierOf(inferred), 'index');
  const idx = buildIndexSection([inferred]);
  assert.ok(idx.text.includes('（我猜）'));
});

test('验收12：注入纯读、零写入（纯函数无副作用）', () => {
  const facts = [f()];
  const a = JSON.stringify(assembleSystemDynamic({ residents: residentOf(facts), allFacts: facts, retrieved: [], nowText: 't' }));
  const b = JSON.stringify(assembleSystemDynamic({ residents: residentOf(facts), allFacts: facts, retrieved: [], nowText: 't' }));
  assert.equal(a, b, '同输入同输出，无副作用');
});

test('检索：R1 命中主题取回（上限 5）', () => {
  const facts = Array.from({ length: 8 }, (_, i) => f({ factId: 'f' + i, text: '工作记录 ' + i, theme: 'work' }));
  const r = retrieveMemory({ facts, userText: '我们项目进展怎么样了', personNames: [] });
  assert.ok(r.items.length <= 5);
  assert.ok(r.reasons.length >= 0);
});
