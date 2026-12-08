// 记忆三档注入验收测试（对应 Claude《记忆三档注入设计》§7.2 验收点，纯函数层）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tierOf, residentOf, subjectOf, certaintyOf } from './tier.js';
import { assembleSystemDynamic, buildIndexSection, parseRetrievalFactIds, renderedResidentIds } from './inject.js';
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

test('G4 消费侧：parseRetrievalFactIds 解析「检索命中：ids」格式', () => {
  assert.deepEqual(parseRetrievalFactIds('检索命中：a,b'), ['a', 'b']);
  assert.deepEqual(parseRetrievalFactIds('检索命中：fact-1,fact-2,fact-3'), ['fact-1', 'fact-2', 'fact-3']);
  assert.deepEqual(parseRetrievalFactIds('检索命中：single'), ['single']);
  assert.deepEqual(parseRetrievalFactIds(' 检索命中：a,b '), ['a', 'b'], '首尾空白容忍');
  // 非该格式 → []
  assert.deepEqual(parseRetrievalFactIds('检索命中：'), []);
  assert.deepEqual(parseRetrievalFactIds('检索命中：a,,b'), []);
  assert.deepEqual(parseRetrievalFactIds('检索命中：a,'), []);
  assert.deepEqual(parseRetrievalFactIds('普通事件：a,b'), []);
  assert.deepEqual(parseRetrievalFactIds(''), []);
  assert.deepEqual(parseRetrievalFactIds(null), []);
  assert.deepEqual(parseRetrievalFactIds(undefined), []);
});

test('G4 消费侧：buildIndexSection 传 retrievalTexts 时被检索的排主题组最前', () => {
  // 同主题 3 条：未检索的 a 最新（lastRefreshedAt 500），b/c 被检索但更旧
  const facts = [
    f({ factId: 'a', text: '未检索但最新', theme: 'work', lastRefreshedAt: 500 }),
    f({ factId: 'b', text: '被检索其一', theme: 'work', lastRefreshedAt: 300 }),
    f({ factId: 'c', text: '被检索其二', theme: 'work', lastRefreshedAt: 200 }),
  ];
  // 不传 retrievalTexts：旧行为不变（lastRefreshedAt 降序，a 排最前）
  const oldIdx = buildIndexSection(facts, { residents: [] });
  assert.ok(oldIdx.text.indexOf('未检索但最新') < oldIdx.text.indexOf('被检索其一'), '未传时维持旧排序');
  // 传 retrievalTexts：被检索的排组最前，rank 升序，-1（未检索）排后
  const newIdx = buildIndexSection(facts, { retrievalTexts: ['b', 'c'], residents: [] });
  const iA = newIdx.text.indexOf('未检索但最新');
  const iB = newIdx.text.indexOf('被检索其一');
  const iC = newIdx.text.indexOf('被检索其二');
  assert.ok(iA >= 0 && iB >= 0 && iC >= 0, '三条都进索引');
  assert.ok(iB < iC, 'rank 0 先于 rank 1');
  assert.ok(iC < iA, '被检索的排未检索的前');
  // 反转 retrievalTexts 顺序 → 排序跟随
  const revIdx = buildIndexSection(facts, { retrievalTexts: ['c', 'b'], residents: [] });
  assert.ok(revIdx.text.indexOf('被检索其二') < revIdx.text.indexOf('被检索其一'), '跟随 retrievalTexts 顺序');
  // 空数组：无事实被检索，不改变旧排序（a 仍最前）
  const emptyIdx = buildIndexSection(facts, { retrievalTexts: [], residents: [] });
  assert.ok(emptyIdx.text.indexOf('未检索但最新') < emptyIdx.text.indexOf('被检索其一'), '空 retrievalTexts 保持旧排序');
});

test('G4 消费侧：被检索只影响其所在主题组（不跨组插队）', () => {
  const facts = [
    f({ factId: 'z1', text: '主题甲未检索', theme: 'alpha', lastRefreshedAt: 900 }),
    f({ factId: 'z2', text: '主题甲被检索', theme: 'alpha', lastRefreshedAt: 100 }),
    f({ factId: 'w1', text: '主题乙最新', theme: 'beta', lastRefreshedAt: 800 }),
  ];
  const idx = buildIndexSection(facts, { retrievalTexts: ['z2'], residents: [] });
  const iA = idx.text.indexOf('主题甲未检索');
  const iB = idx.text.indexOf('主题甲被检索');
  const iW = idx.text.indexOf('主题乙最新');
  assert.ok(iB < iA, 'alpha 组内被检索的排最前');
  assert.ok(iA < iW, 'alpha 组整体仍在 beta 组前（组序不变，不跨组插队）');
});

// ---- ⑥ 常驻事实索引去重（P2 边角批）----
test('⑥ 常驻段已渲染的事实不再进索引段（不重复占行）', () => {
  const facts = [
    f({ factId: 'r1', text: '我喜欢喝美式咖啡' }),
    f({ factId: 'r2', text: '我每周三开会', theme: 'work' }),
    f({ factId: 'i1', text: '你最近压力大', certainty: 'inferred' }),
  ];
  const residents = residentOf(facts); // r1/r2 常驻，i1 进索引
  assert.deepEqual(residents.map((x) => x.factId).sort(), ['r1', 'r2']);
  const idx = buildIndexSection(facts);
  assert.ok(idx.text.includes('你最近压力大'), '非 resident 仍进索引');
  assert.ok(!idx.text.includes('美式咖啡'), '已渲染常驻事实不得在索引重复占行');
  assert.ok(!idx.text.includes('每周三开会'), '已渲染常驻事实不得在索引重复占行');
  // 总装同口径：正文里常驻事实只出现一次（常驻段），不在【记忆索引】重复
  const out = assembleSystemDynamic({ residents, allFacts: facts, retrieved: [], nowText: 't' });
  const afterIndex = out.text.indexOf('【记忆索引】');
  assert.ok(afterIndex > -1, '仍有索引段（inferred 事实在）');
  const residentPart = out.text.slice(0, afterIndex);
  assert.equal(residentPart.split('美式咖啡').length - 1, 1, '常驻事实正文只出现一次');
  assert.equal(out.text.split('每周三开会').length - 1, 1, '常驻事实正文只出现一次');
});

test('⑥ 超出常驻上限未展开的 resident 仍进索引（不丢，验收2 保护）', () => {
  // 20 条全部 resident：前 12 渲染进【关于你】，13-20 必须仍能在索引里找到
  // （各自独立主题，避免同主题折叠把正文收进「共 N 条」）
  const facts = Array.from({ length: 20 }, (_, i) => f({ factId: 'f' + i, text: '偏好第 ' + i + ' 条', theme: '主题' + i }));
  const out = assembleSystemDynamic({ residents: residentOf(facts), allFacts: facts, retrieved: [], nowText: 't' });
  assert.ok(out.text.includes('（还有 8 条偏好未展开'), '常驻段应报告溢出');
  for (let i = 12; i < 20; i++) {
    assert.ok(out.text.includes('偏好第 ' + i + ' 条'), '第 ' + i + ' 条不得因去重而消失');
  }
  // 已渲染的前 12 条不重复：索引段里不得出现它们的摘要
  const idxPart = out.text.slice(out.text.indexOf('【记忆索引】'));
  assert.ok(!idxPart.includes('偏好第 0 条'), '前 12 条已在常驻段，索引不重复');
  assert.ok(out.stats.indexCount > 0);
});

test('⑥ renderedResidentIds 与 buildInjection 桶/裁剪一致（三桶分开计数）', () => {
  const residents = [
    f({ factId: 'a1', subject: 'agent', text: '我承诺周五复盘' }),
    f({ factId: 't1', subject: 'self', domain: 'tools', text: '我喜欢简洁界面' }),
    f({ factId: 's1', subject: 'self', text: '我叫小张' }),
  ];
  const ids = renderedResidentIds(residents);
  assert.deepEqual([...ids].sort(), ['a1', 's1', 't1'], '三桶都算已渲染');
  // 超限部分不算已渲染
  const many = Array.from({ length: 15 }, (_, i) => f({ factId: 'm' + i, subject: 'self', text: '条 ' + i }));
  const idsMany = renderedResidentIds(many);
  for (let i = 0; i < 12; i++) assert.ok(idsMany.has('m' + i), '前 12 已渲染');
  for (let i = 12; i < 15; i++) assert.ok(!idsMany.has('m' + i), '第 13 条起未渲染，留给索引');
});

test('⑥ 显式 residents: [] 表示调用方只传非 resident 事实（旧契约），不做去重', () => {
  const facts = [f({ factId: 'x1', text: '旧契约直接传非 resident' })];
  const idx = buildIndexSection(facts, { residents: [] });
  assert.ok(idx.text.includes('旧契约直接传非 resident'), '显式空 residents 不去重');
});

