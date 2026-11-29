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
