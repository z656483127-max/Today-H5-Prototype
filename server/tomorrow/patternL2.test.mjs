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
  L2_PROMPT,
  L2_PATTERNS_MAX,
  validL2Patterns,
  l2WithModel,
  l2Profile,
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

// —— 追加：patternL2 接真模型（gateway · 2026-11-30，学 fourSelf）——

test('L2_PROMPT 输出要求：patterns 键 + 最近 N 次口径 + 禁止性格定性 + 空兜底不编', () => {
  const p = L2_PROMPT;
  assert.ok(p.includes('"patterns"'), '含 patterns 键');
  assert.ok(p.includes('{"patterns":[]}'), '无依据空兜底');
  assert.ok(p.includes('只输出 JSON'), '限定只输出 JSON');
  assert.ok(p.includes('最近 N 次'), '样本口径为最近 N 次');
  assert.ok(p.includes('你总是'), '禁止「你总是」性格定性');
  assert.ok(p.includes('你就是'), '禁止「你就是」性格定性');
  assert.equal(L2_PATTERNS_MAX, 8);
});

test('validL2Patterns：非数组安全 + 空 topic/pattern 过滤（不编）', () => {
  assert.deepEqual(validL2Patterns(null), []);
  assert.deepEqual(validL2Patterns('x'), []);
  assert.deepEqual(validL2Patterns([null, 'bad', {}, { topic: '  ', pattern: '最近 3 次' }, { topic: '工作', pattern: '   ' }]), []);
});

test('validL2Patterns：字段清洗 + 长度截断 + evidence 清洗与上限', () => {
  const long = '长'.repeat(400);
  const r = validL2Patterns([
    { topic: ' 工作 ', pattern: ' 最近 3 次都在深夜处理工作 ', evidence: [' e1 ', '  ', 42, 'e2', 'e3', 'e4', 'e5', 'e6'] },
    { topic: long, pattern: long, evidence: ['x'] },
  ]);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { topic: '工作', pattern: '最近 3 次都在深夜处理工作', evidence: ['e1', 'e2', 'e3', 'e4', 'e5'] });
  assert.equal(r[1].topic.length, 60);
  assert.equal(r[1].pattern.length, 300);
});

test('validL2Patterns：上限 8（第 9 条起截断）', () => {
  const arr = Array.from({ length: 10 }, (_, i) => ({ topic: 't' + i, pattern: '最近 ' + (i + 1) + ' 次', evidence: ['e'] }));
  const r = validL2Patterns(arr);
  assert.equal(r.length, 8);
  assert.equal(r[0].topic, 't0');
  assert.equal(r[7].topic, 't7');
});

test('l2WithModel 空输入 → ok:false empty_input（不外呼）', async () => {
  const r = await l2WithModel({ eventsText: '   ', text: '' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'empty_input');
});

test('l2Profile 规则基线（PATTERN_L2_MODEL!=1）→ mode:rule + 空 patterns + 不猜测', async () => {
  const r = await l2Profile({ eventsText: '- 2026-11-28 深夜 整理合作方案', env: {} });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.llmImplemented, false);
  assert.deepEqual(r.patterns, []);
  assert.ok(r.rule.includes('仅陈述共现'));
});
