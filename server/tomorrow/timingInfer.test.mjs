// B3 #50 时机判断测试：三档（not_now / now / unknown）、优先级、边界、unknown 不猜、确定性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingInfer, TIMING_WINDOW_MS, TIMING_RULE_NOTE } from './timingInfer.js';

const T0 = 1_800_000_000_000;

test('scene=rest → not_now（情境休息优先，全延后 0 给）', () => {
  const r = timingInfer({ scene: 'rest', taskDue: T0 + 1000, now: T0 });
  assert.equal(r.decision, 'not_now');
  assert.equal(r.reason, '情境=休息，时机不行');
  assert.equal(r.keyline, '时机不行 → 全延后（0 给）');
  assert.equal(r.rule, TIMING_RULE_NOTE);
});

test('taskDue 临近（≤2h）→ now；边界恰好 2h → now；更远 → unknown', () => {
  assert.equal(timingInfer({ taskDue: new Date(T0 + TIMING_WINDOW_MS).toISOString(), now: T0 }).decision, 'now', '恰 2h 边界 → now');
  assert.equal(timingInfer({ taskDue: new Date(T0 + 3600_000).toISOString(), now: T0 }).decision, 'now');
  assert.equal(timingInfer({ taskDue: T0 - 3600_000, now: T0 }).decision, 'now', '已逾期 → now');
  assert.equal(timingInfer({ taskDue: new Date(T0 + 3 * 3600_000).toISOString(), now: T0 }).decision, 'unknown');
});

test('其余 → unknown（不猜），rule 如实标注', () => {
  const r = timingInfer({ scene: 'work', hour: 10, now: T0 });
  assert.equal(r.decision, 'unknown');
  assert.equal(r.hour, 10);
  assert.ok(r.reason.includes('不猜'));
  assert.equal(r.rule, TIMING_RULE_NOTE);
  assert.equal(timingInfer({}).decision, 'unknown');
  assert.equal(timingInfer({ scene: 'work', taskDue: 'not-a-date', now: T0 }).decision, 'unknown');
});

test('rest 优先于 taskDue 临近（优先级 1 > 2）', () => {
  const r = timingInfer({ scene: 'rest', taskDue: T0 + 60_000, now: T0 });
  assert.equal(r.decision, 'not_now');
});

test('确定性：同输入多次输出一致', () => {
  const a = JSON.stringify(timingInfer({ scene: 'work', taskDue: new Date(T0 + 3600_000).toISOString(), now: T0 }));
  const b = JSON.stringify(timingInfer({ scene: 'work', taskDue: new Date(T0 + 3600_000).toISOString(), now: T0 }));
  assert.equal(a, b);
});
