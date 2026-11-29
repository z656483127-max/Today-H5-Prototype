// patternL2.test.mjs — B3 #53 预判 L2 模式识别纯函数测试（无副作用）。
// 覆盖：时段分桶边界、同主题+同时段共现≥3 生成低置信模式、阈值/不同时段/不同主题不合并、
//      非法输入 fail-closed、modelPath 默认禁用（不静默 mock）、只陈述不加建议（无 advice 字段）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PATTERN_CONFIDENCE,
  PATTERN_MIN_OBSERVATIONS,
  PATTERN_MODEL_PATH_ENABLED,
  TIME_SLOTS,
  slotOfHour,
  inferPatterns,
} from './patternL2.js';

const T = (id, text, hour, day = 20) => ({
  id,
  taskType: 'plan',
  name: text,
  description: text,
  createdAt: new Date(2026, 10, day, hour, 5, 0).toISOString(),
  result: { title: text },
});
const ADVICE_KEYS = ['advice', 'recommendation', 'suggestion', 'decision', 'action', 'nextAction', 'shouldDo'];

test('时段分桶：night 跨零点 / early / morning / afternoon / evening 边界', () => {
  assert.equal(slotOfHour(3).key, 'night');
  assert.equal(slotOfHour(23).key, 'night');
  assert.equal(slotOfHour(4).key, 'night');
  assert.equal(slotOfHour(5).key, 'early');
  assert.equal(slotOfHour(8).key, 'early');
  assert.equal(slotOfHour(9).key, 'morning');
  assert.equal(slotOfHour(11).key, 'morning');
  assert.equal(slotOfHour(12).key, 'afternoon');
  assert.equal(slotOfHour(17).key, 'afternoon');
  assert.equal(slotOfHour(18).key, 'evening');
  assert.equal(slotOfHour(21).key, 'evening');
  assert.equal(slotOfHour(22).key, 'night');
  assert.equal(slotOfHour(24), null);
  assert.equal(slotOfHour(-1), null);
  assert.equal(slotOfHour(1.5), null);
  assert.equal(TIME_SLOTS.length, 5);
});

test('共现基线：同主题+同时段 3 次 → 一条低置信模式（只陈述，不加建议）', () => {
  const r = inferPatterns({ tasks: [T('t1', '整理合作方案', 10, 20), T('t2', '整理合作方案', 10, 21), T('t3', '整理合作方案', 10, 22)] });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.confidence, 'low');
  assert.equal(r.patterns.length, 1);
  const p = r.patterns[0];
  assert.equal(p.observations, 3);
  assert.equal(p.confidence, 'low');
  assert.equal(p.slot.key, 'morning');
  assert.match(p.statement, /你通常在「上午」时段处理/);
  assert.match(p.statement, /共 3 次/);
  assert.match(p.statement, /低置信/);
  assert.ok(!/应该|建议|推荐/.test(p.statement), '只陈述，不加建议：' + p.statement);
  assert.equal(p.evidence.length, 3);
  assert.ok(p.evidence.every((e) => e.type === 'task' && e.id && e.at));
  assert.equal(p.advisory, null);
  for (const k of ADVICE_KEYS) assert.equal(Object.prototype.hasOwnProperty.call(p, k), false, '模式记录不得含建议字段：' + k);
  assert.equal(r.modelPath.enabled, PATTERN_MODEL_PATH_ENABLED);
  assert.equal(PATTERN_MODEL_PATH_ENABLED, false);
});

test('阈值边界：默认 2 次不生成；minObservations=2 可生成', () => {
  const two = [T('t1', '整理合作方案', 10, 20), T('t2', '整理合作方案', 10, 21)];
  assert.equal(inferPatterns({ tasks: two }).patterns.length, 0);
  const r2 = inferPatterns({ tasks: two, minObservations: 2 });
  assert.equal(r2.patterns.length, 1);
  assert.equal(r2.patterns[0].observations, 2);
  assert.equal(PATTERN_MIN_OBSERVATIONS, 3);
});

test('不同时段 / 不同主题不合并', () => {
  const diffSlot = inferPatterns({ tasks: [T('t1', '整理合作方案', 10, 20), T('t2', '整理合作方案', 14, 21), T('t3', '整理合作方案', 20, 22)] });
  assert.equal(diffSlot.patterns.length, 0);
  const diffTopic = inferPatterns({ tasks: [T('t1', '整理合作方案', 10, 20), T('t2', '整理竞品资料', 10, 21), T('t3', '联系供应商', 10, 22)] });
  assert.equal(diffTopic.patterns.length, 0);
});

test('跨天同主题同时段仍共现（历史序列合并）', () => {
  const r = inferPatterns({ tasks: [T('t1', '整理合作方案', 10, 1), T('t2', '整理合作方案', 10, 10), T('t3', '整理合作方案', 10, 28)] });
  assert.equal(r.patterns.length, 1);
  assert.equal(r.patterns[0].observations, 3);
});

test('排序：观测次数多的在前；结果确定', () => {
  const tasks = [
    T('a1', '整理合作方案', 10, 20), T('a2', '整理合作方案', 10, 21), T('a3', '整理合作方案', 10, 22), T('a4', '整理合作方案', 10, 23),
    T('b1', '联系供应商', 20, 20), T('b2', '联系供应商', 20, 21), T('b3', '联系供应商', 20, 22),
  ];
  const r = inferPatterns({ tasks });
  assert.equal(r.patterns.length, 2);
  assert.ok(r.patterns[0].observations >= r.patterns[1].observations);
  assert.equal(r.patterns[0].observations, 4);
});

test('非法任务条目跳过（不伪造）：null / 缺时间 / 缺主题', () => {
  const r = inferPatterns({ tasks: [null, {}, { id: 'x', createdAt: 'bad' }, T('t1', '整理合作方案', 10), T('t2', '整理合作方案', 10), T('t3', '整理合作方案', 10)] });
  assert.equal(r.ok, true);
  assert.equal(r.counts.skipped, 3);
  assert.equal(r.counts.usable, 3);
  assert.equal(r.patterns.length, 1);
});

test('空态：无任务 → patterns=[] counts 正确', () => {
  const r = inferPatterns({ tasks: [] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.patterns, []);
  assert.equal(r.counts.patterns, 0);
});

test('非法输入 fail-closed（输入/数组/阈值/maxPatterns）', () => {
  assert.equal(inferPatterns(null).error.code, 'pattern.invalid_input');
  assert.equal(inferPatterns([]).error.code, 'pattern.invalid_input');
  assert.equal(inferPatterns({ tasks: 'x' }).error.code, 'pattern.invalid_input');
  assert.equal(inferPatterns({ tasks: [], minObservations: 1 }).error.code, 'pattern.invalid_input');
  assert.equal(inferPatterns({ tasks: [], minObservations: 2.5 }).error.code, 'pattern.invalid_input');
  assert.equal(inferPatterns({ tasks: [], maxPatterns: 0 }).error.code, 'pattern.invalid_input');
});

test('modelPath 默认禁用：model/fake 一律 fail-closed（不静默 mock），未知 mode 非法', () => {
  for (const mode of ['model', 'fake', 'mock']) {
    const r = inferPatterns({ tasks: [], mode });
    assert.equal(r.ok, false, mode);
    assert.equal(r.error.code, 'pattern.model_disabled');
  }
  assert.equal(inferPatterns({ tasks: [], mode: 'bogus' }).error.code, 'pattern.invalid_input');
  assert.equal(inferPatterns({ tasks: [], mode: 'rule' }).ok, true);
});
