// riskL3.test.mjs — B3 #54 预判 L3 风险预警纯函数测试（无副作用）。
// 覆盖：hard 规则（miss_due 临近/过期、stale_pending、unknown_outcome、overload）、evidence 必填、
//      advisory 恒 null、L4/结论字段缺失断言（assertNoL4 fail-closed）、modelPath 默认禁用、非法输入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RISK_CONFIDENCE,
  RISK_DEFAULTS,
  RISK_MODEL_PATH_ENABLED,
  L4_SUPPORTED,
  L4_FORBIDDEN_FIELDS,
  detectRisks,
  assertNoL4,
  L3_PROMPT,
  L3_MAX_REMINDERS,
  validL3Reminders,
  l3WithModel,
  l3Profile,
} from './riskL3.js';

const NOW = new Date(2026, 10, 28, 10, 0, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
const T = (id, over = {}) => ({
  id,
  taskType: 'plan',
  name: '任务 ' + id,
  status: 'succeeded',
  disposition: 'pending',
  createdAt: iso(NOW - 3600 * 1000),
  result: { title: '任务 ' + id },
  ...over,
});
const S = (taskId, deferredUntil, over = {}) => ({ taskId, state: 'deferred', deferredUntil: iso(deferredUntil), ...over });

test('miss_due：延后窗口临近（≤24h）触发 medium，evidence 必填，advisory=null，含「你怎么看」', () => {
  const r = detectRisks({ tasks: [T('t1')], taskStates: [S('t1', NOW + 2 * 3600 * 1000)], now: () => NOW });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.warnings.length, 1);
  const w = r.warnings[0];
  assert.equal(w.risk, 'miss_due');
  assert.equal(w.severity, 'medium');
  assert.equal(w.confidence, 'medium');
  assert.equal(w.advisory, null, 'advisory 恒 null（只给依据不给结论）');
  assert.ok(Array.isArray(w.evidence) && w.evidence.length >= 3);
  assert.match(w.statement, /如果按现在这样/);
  assert.match(w.statement, /可能会/);
  assert.match(w.statement, /你怎么看/);
  assert.ok(!/你应该|建议你|结论是/.test(w.statement), 'L3 不得给结论/命令：' + w.statement);
  assert.equal(w.askUser, '你怎么看？');
  assert.equal(assertNoL4(w), true);
});

test('miss_due：已过期 → high；窗口外（>24h）不预警', () => {
  const overdue = detectRisks({ tasks: [T('t1')], taskStates: [S('t1', NOW - 3600 * 1000)], now: () => NOW });
  assert.equal(overdue.warnings[0].severity, 'high');
  const far = detectRisks({ tasks: [T('t1')], taskStates: [S('t1', NOW + 48 * 3600 * 1000)], now: () => NOW });
  assert.equal(far.warnings.length, 0);
  const custom = detectRisks({ tasks: [T('t1')], taskStates: [S('t1', NOW + 40 * 3600 * 1000)], now: () => NOW, windowHours: 48 });
  assert.equal(custom.warnings.length, 1);
});

test('stale_pending：已成功但悬置 ≥3 天触发；2 天/新任务不触发', () => {
  const stale = detectRisks({ tasks: [T('old', { createdAt: iso(NOW - 4 * 24 * 3600 * 1000) }), T('fresh')], now: () => NOW });
  assert.equal(stale.warnings.filter((w) => w.risk === 'stale_pending').length, 1);
  const w = stale.warnings.find((x) => x.risk === 'stale_pending');
  assert.equal(w.advisory, null);
  assert.ok(w.evidence.length >= 3);
  assert.match(w.statement, /悬置 4 天/);
  const notStale = detectRisks({ tasks: [T('mid', { createdAt: iso(NOW - 2 * 24 * 3600 * 1000) })], now: () => NOW });
  assert.equal(notStale.warnings.length, 0);
  const custom = detectRisks({ tasks: [T('mid', { createdAt: iso(NOW - 2 * 24 * 3600 * 1000) })], now: () => NOW, staleDays: 2 });
  assert.equal(custom.warnings.filter((w) => w.risk === 'stale_pending').length, 1);
});

test('unknown_outcome：needs_reconciliation 触发 high', () => {
  const r = detectRisks({ tasks: [T('u1', { status: 'needs_reconciliation' })], now: () => NOW });
  const w = r.warnings.find((x) => x.risk === 'unknown_outcome');
  assert.ok(w, '应触发 unknown_outcome');
  assert.equal(w.severity, 'high');
  assert.equal(w.advisory, null);
  assert.ok(w.evidence.some((e) => e.field === 'status' && e.value === 'needs_reconciliation'));
});

test('overload：待处置任务 ≥5 触发；4 个不触发；阈值可配', () => {
  const five = [T('p1'), T('p2'), T('p3'), T('p4'), T('p5')];
  const r = detectRisks({ tasks: five, now: () => NOW });
  const w = r.warnings.find((x) => x.risk === 'overload');
  assert.ok(w);
  assert.equal(w.advisory, null);
  assert.ok(w.evidence.some((e) => e.field === 'pendingCount' && e.value === 5));
  assert.equal(detectRisks({ tasks: five.slice(0, 4), now: () => NOW }).warnings.filter((x) => x.risk === 'overload').length, 0);
  assert.equal(detectRisks({ tasks: five.slice(0, 4), now: () => NOW, overloadPending: 4 }).warnings.filter((x) => x.risk === 'overload').length, 1);
});

test('L4 永不做：warning 不含任何 L4/结论字段，assertNoL4 fail-closed', () => {
  const r = detectRisks({ tasks: [T('t1', { status: 'needs_reconciliation' })], taskStates: [S('t1', NOW + 3600 * 1000)], now: () => NOW });
  assert.ok(r.warnings.length >= 2);
  for (const w of r.warnings) {
    assert.equal(assertNoL4(w), true);
    for (const k of L4_FORBIDDEN_FIELDS) assert.equal(Object.prototype.hasOwnProperty.call(w, k), false, 'L4 字段不得存在：' + k);
    assert.equal(w.advisory, null);
    assert.ok(Array.isArray(w.evidence) && w.evidence.length >= 1);
  }
  assert.equal(L4_SUPPORTED, false);
  assert.equal(r.l4.supported, false);
  assert.equal(r.l4.attempted, false);
  assert.ok(!('l4Decision' in r.warnings[0]));
  // 注入结论/L4 字段必须立刻抛错
  assert.throws(() => assertNoL4({ ...r.warnings[0], advisory: '你应该先做 A' }), /advisory 必须恒为 null/);
  assert.throws(() => assertNoL4({ ...r.warnings[0], decision: 'do A' }), /L4\/结论字段/);
  assert.throws(() => assertNoL4({ ...r.warnings[0], evidence: [] }), /必须有依据/);
});

test('排序：high 在 medium 前；无预警时 counts 为零/empty', () => {
  const r = detectRisks({ tasks: [T('ok')], now: () => NOW });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.counts.warnings, 0);
  assert.equal(r.counts.byRisk.miss_due, 0);
  const mixed = detectRisks({ tasks: [T('u', { status: 'needs_reconciliation' }), T('p')], taskStates: [S('p', NOW + 3600 * 1000)], now: () => NOW });
  const sev = mixed.warnings.map((w) => w.severity);
  assert.equal(sev[0], 'high');
  assert.ok(sev.indexOf('high') <= sev.indexOf('medium'));
});

test('非法输入 fail-closed', () => {
  assert.equal(detectRisks(null).error.code, 'risk.invalid_input');
  assert.equal(detectRisks([]).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ tasks: 'x' }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ taskStates: 'x' }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ windowHours: 0 }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ windowHours: 1000 }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ staleDays: 0.5 }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ staleDays: 400 }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ overloadPending: 0 }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({ overloadPending: 1.5 }).error.code, 'risk.invalid_input');
});

test('modelPath 默认禁用：model/fake 一律 fail-closed（不静默 mock）', () => {
  for (const mode of ['model', 'fake', 'mock']) {
    const r = detectRisks({ mode });
    assert.equal(r.ok, false, mode);
    assert.equal(r.error.code, 'risk.model_disabled');
  }
  assert.equal(detectRisks({ mode: 'bogus' }).error.code, 'risk.invalid_input');
  assert.equal(detectRisks({}).ok, true);
  assert.equal(RISK_MODEL_PATH_ENABLED, false);
  assert.equal(RISK_CONFIDENCE, 'medium');
  assert.equal(RISK_DEFAULTS.overloadPending, 5);
});

// —— 追加：riskL3 接真模型（gateway · 2026-11-30，学 fourSelf）——

test('L3_PROMPT 输出要求与红线：reminders 三字段 + 空兜底 + 禁诊断/禁焦虑指标/禁定论', () => {
  assert.ok(L3_PROMPT.includes('"reminders"'), '含 reminders 键');
  assert.ok(L3_PROMPT.includes('"topic"') && L3_PROMPT.includes('"reminder"') && L3_PROMPT.includes('"basis"'), '含 topic/reminder/basis 三字段');
  assert.ok(L3_PROMPT.includes('{"reminders":[]}'), '无依据空兜底');
  assert.ok(L3_PROMPT.includes('只输出 JSON'), '限定只输出 JSON');
  assert.ok(L3_PROMPT.includes('不下诊断'), '禁止诊断');
  assert.ok(L3_PROMPT.includes('焦虑指标'), '禁止评分/百分比/风险等级数字');
  assert.ok(L3_PROMPT.includes('你有风险'), '禁止「你有风险」定论');
  assert.ok(L3_PROMPT.includes('你不该'), '禁止「你不该」命令');
  assert.ok(L3_PROMPT.includes('临近截止') && L3_PROMPT.includes('重复遗忘') && L3_PROMPT.includes('健康信号'), '三类值得提醒的事');
});

test('validL3Reminders：非数组安全 + 清洗 + 空 reminder 丢弃', () => {
  assert.deepEqual(validL3Reminders(null), []);
  assert.deepEqual(validL3Reminders('x'), []);
  assert.deepEqual(validL3Reminders(undefined), []);
  assert.deepEqual(
    validL3Reminders([{ topic: '  截止提醒 ', reminder: '  如果按现在这样，周报可能会错过，你怎么看？  ', basis: '  截止时间明天  ' }]),
    [{ topic: '截止提醒', reminder: '如果按现在这样，周报可能会错过，你怎么看？', basis: '截止时间明天' }],
  );
  assert.equal(validL3Reminders([{ topic: 'x', reminder: '   ', basis: 'y' }]).length, 0, '空 reminder 丢弃');
  assert.equal(validL3Reminders([{ reminder: '只有提醒没有主题' }])[0].topic, '');
});

test('validL3Reminders：过滤焦虑词（风险等级/评分/百分比/%）整条丢弃', () => {
  const r = validL3Reminders([
    { topic: 'a', reminder: '你有风险等级 3 的事项', basis: 'x' },
    { topic: 'b', reminder: '评分 8 分，状态良好', basis: 'x' },
    { topic: 'c', reminder: '完成百分比 80%', basis: 'x' },
    { topic: 'd', reminder: '完成度 90%', basis: 'x' },
    { topic: 'e', reminder: '如果按现在这样，可能会晚睡，你怎么看？', basis: '连续三天 12 点后入睡' },
  ]);
  assert.equal(r.length, 1);
  assert.equal(r[0].topic, 'e');
  assert.equal(r[0].reminder, '如果按现在这样，可能会晚睡，你怎么看？');
  assert.ok(!/风险等级|评分|百分比|%/.test(r[0].topic + r[0].reminder + r[0].basis), '保留条目无焦虑词');
});

test('validL3Reminders：上限 5 条 + 超长字段截断', () => {
  assert.equal(L3_MAX_REMINDERS, 5);
  const many = Array.from({ length: 8 }, (_, i) => ({ topic: 't' + i, reminder: '提醒 ' + i, basis: '依据 ' + i }));
  assert.equal(validL3Reminders(many).length, 5);
  const long = validL3Reminders([{ topic: 't'.repeat(100), reminder: 'r'.repeat(300), basis: 'b'.repeat(500) }]);
  assert.equal(long.length, 1);
  assert.equal(long[0].topic.length, 40);
  assert.equal(long[0].reminder.length, 120);
  assert.equal(long[0].basis.length, 300);
});

test('l3WithModel 空输入 → ok:false empty_input（不外呼）', async () => {
  const r = await l3WithModel({ text: '   ' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'empty_input');
});

test('l3WithModel 真实模型门禁关闭 → model_not_enabled（mock 不作数，绝不伪装）', async () => {
  const { gate, CAP } = await import('../../server/ports/capability.js');
  const wouldCallReal = gate(CAP.REAL_MODEL).ok && String(process.env.DEEPSEEK_API_KEY || '').startsWith('sk-');
  if (wouldCallReal) return; // 环境启用真实模型时不外呼：跳过（与 lib/llm 门禁一致）
  const r = await l3WithModel({ text: '明天要交周报，还没开始写' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'model_not_enabled');
  assert.match(r.message, /真实模型未启用/);
});

test('l3Profile 规则基线（RISK_L3_MODEL!=1）→ mode:rule + 空提醒 + 红线标注', async () => {
  const r = await l3Profile({ text: '明天截止', env: {} });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.llmImplemented, false);
  assert.deepEqual(r.reminders, []);
  assert.ok(r.redline.includes('L4'), '含 L4 永不做红线');
  assert.ok(r.redline.includes('不下诊断'), '含不下诊断红线');
});
