// powerPressure.test.mjs —— B3 #41 权力-鼓励-压力八格（仅自述映射，gateway 禁用）测试。
// 覆盖：八格映射表逐格、classifyAxis 高/低/unclear、三轴齐全→cell、缺失/不完整→null+note、
//       空态 null、llmImplemented:false、非法输入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { powerPressureOf, classifyAxis, EIGHT_CELLS, POWER_PRESSURE_MODEL } from './powerPressure.js';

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
