// powerPressure.test.mjs —— B3 #41 权力-鼓励-压力八格（仅自述映射，gateway 禁用）测试。
// 覆盖：八格映射表逐格、classifyAxis 高/低/unclear、三轴齐全→cell、缺失/不完整→null+note、
//       空态 null、llmImplemented:false、非法输入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { powerPressureOf, classifyAxis, EIGHT_CELLS, POWER_PRESSURE_MODEL, PP_PROMPT, PP_AXES, PP_VALUES, validPpCells, ppWithModel, ppProfile } from './powerPressure.js';

test('EIGHT_CELLS 八格名单与 model 默认禁用', () => {
  assert.deepEqual(Object.values(EIGHT_CELLS).sort(), ['健康整合', '讨好型', '成就驱动', '自由', '高压服从', '放养', '孤立', '忽视'].sort());
  assert.deepEqual(POWER_PRESSURE_MODEL, { llmImplemented: false });
});

test('classifyAxis：高/低/unclear/空', () => {
  assert.equal(classifyAxis('权力主导'), 'high');
  assert.equal(classifyAxis('高压'), 'high');
  assert.equal(classifyAxis('较弱'), 'low');
  assert.equal(classifyAxis('一般'), null);
  assert.equal(classifyAxis(null), null);
  assert.equal(classifyAxis('  '), null);
});

test('八格映射逐格（三轴齐全→cell 标注，basis=用户自述）', () => {
  const cases = [
    [{ power: '高', encouragement: '高', pressure: '低' }, '健康整合'],
    [{ power: '低', encouragement: '高', pressure: '低' }, '讨好型'],
    [{ power: '高', encouragement: '低', pressure: '低' }, '成就驱动'],
    [{ power: '低', encouragement: '低', pressure: '低' }, '自由'],
    [{ power: '高', encouragement: '高', pressure: '高' }, '高压服从'],
    [{ power: '低', encouragement: '低', pressure: '高' }, '放养'],
    [{ power: '高', encouragement: '低', pressure: '高' }, '孤立'],
    [{ power: '低', encouragement: '高', pressure: '高' }, '忽视'],
  ];
  for (const [cause, label] of cases) {
    const r = powerPressureOf({ cause });
    assert.equal(r.cell.label, label, label + ' 映射失败');
    assert.equal(r.cell.basis, '用户自述（L0 三力配比）');
    assert.equal(r.llmImplemented, false);
  }
});

test('自述不完整（存在未判维度）→ cell=null + note', () => {
  const r = powerPressureOf({ cause: { power: '权力主导', pressure: null } });
  assert.equal(r.cell, null);
  assert.ok(r.note.includes('自述不完整'));
  assert.deepEqual(r.axes, { power: 'high', encouragement: null, pressure: null });
});

test('空态：无自述 → cell=null + note（推断未接入不编造）', () => {
  const r = powerPressureOf({ cause: {} });
  assert.equal(r.cell, null);
  assert.ok(r.note.includes('无自述'));
  assert.equal(r.llmImplemented, false);
  assert.deepEqual(powerPressureOf({}).axes, { power: null, encouragement: null, pressure: null });
});

test('非法输入安全', () => {
  const r = powerPressureOf({ cause: 'bad' });
  assert.equal(r.cell, null);
  assert.equal(powerPressureOf(null).cell, null);
});

// —— 追加：powerPressure 接真模型（gateway · 2026-11-30，学 fourSelf）——

test('PP_PROMPT 输出要求：八格三轴 + 四值 + 空兜底不编', () => {
  assert.ok(PP_PROMPT.includes('"cells"'), '含 cells 键');
  assert.ok(PP_PROMPT.includes('"axis"'), '含 axis 键');
  assert.ok(PP_PROMPT.includes('"value"'), '含 value 键');
  assert.ok(PP_PROMPT.includes('"evidence"'), '含 evidence 键');
  assert.ok(PP_PROMPT.includes('{"cells":[]}'), '无依据空兜底');
  for (const a of PP_AXES) assert.ok(PP_PROMPT.includes(a), '含轴 ' + a);
  for (const v of PP_VALUES) assert.ok(PP_PROMPT.includes(v), '含值 ' + v);
  assert.ok(PP_PROMPT.includes('只输出 JSON'), '限定只输出 JSON');
});

test('validPpCells 白名单校验：非法名过滤 + 字段清洗 + 去重 + 非数组安全', () => {
  assert.deepEqual(validPpCells(null), []);
  assert.deepEqual(validPpCells('x'), []);
  assert.deepEqual(
    validPpCells([
      { axis: 'power', value: '主导', evidence: '“家里大小事都听我的”' },
      { axis: 'encouragement', value: '高', evidence: '  团队常夸我  ' },
      { axis: 'x', value: '高', evidence: '非法轴' },          // 非法 axis → 过滤
      { axis: 'pressure', value: '爆炸', evidence: '非法值' },  // 非法 value → 过滤
      { axis: 'power', value: '低', evidence: '重复轴' },       // 重复轴 → 去重保留首条
      'bad',
      null,
    ]),
    [
      { axis: 'power', value: '主导', evidence: '“家里大小事都听我的”' },
      { axis: 'encouragement', value: '高', evidence: '团队常夸我' },
    ],
  );
});

test('validPpCells 四值白名单逐个合法', () => {
  for (const v of PP_VALUES) {
    assert.deepEqual(
      validPpCells([{ axis: 'power', value: v }]),
      [{ axis: 'power', value: v, evidence: '' }],
      '值 ' + v + ' 应通过白名单',
    );
  }
});

test('ppWithModel 空输入 → ok:false empty_input（不外呼）', async () => {
  const r = await ppWithModel({ memories: [], text: '   ' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'empty_input');
});

test('ppProfile 规则基线（POWER_PRESSURE_MODEL!=1）→ mode:rule + 空 cells + 不猜测', async () => {
  const r = await ppProfile({ memories: [{ content: '家里我说了算' }], text: '今天聊了家庭分工', env: {} });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.llmImplemented, false);
  assert.deepEqual(r.cells, []);
  assert.ok(r.rule.includes('绝不静默 mock'));
});
