// 价值排序四条依据工程化验收（宪法 §五 验算表三例 + 边界）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priorityOf, priorityBoard } from './priorityOf.js';

test('验算1：妈妈复查（下周三，状态忙，在意家人）→ 给，P1 一句形态', () => {
  const r = priorityOf({ window: 'week', irreversible: false, capacity: 'tight', pref: 1 });
  assert.equal(r.form, 'one');
  assert.equal(r.priority, 'P1');
  assert.equal(r.taboo ? true : false, false);
});

test('验算2：季度财报（截止日，通勤）→ 给，P0 一句话', () => {
  const r = priorityOf({ window: 'today', irreversible: true, capacity: 'tight' });
  assert.equal(r.urgent, 3, '截止不可逆权重拉满');
  assert.equal(r.priority, 'P0');
  assert.equal(r.form, 'one');
});

test('验算3：朋友生日（今天，状态随意）→ 给，完整卡', () => {
  const r = priorityOf({ window: 'today', capacity: 'ok' });
  assert.equal(r.priority, 'P0');
  assert.equal(r.form, 'full');
});

test('禁忌一票否决：不再打分，直接 P3 延后', () => {
  const r = priorityOf({ taboo: true, window: 'today', irreversible: true });
  assert.equal(r.priority, 'P3');
  assert.equal(r.urgent, 0);
});

test('无期限无状态 → P3', () => {
  assert.equal(priorityOf({}).priority, 'P3');
});

test('批量排期：分组且组内按 urgent 降序', () => {
  const board = priorityBoard([
    { id: 'a', window: 'today', irreversible: true, capacity: 'ok' },
    { id: 'b', window: 'month', capacity: 'ok' },
    { id: 'c', taboo: true, window: 'today' },
  ]);
  assert.equal(board.P0[0].id, 'a');
  assert.equal(board.P3.some((x) => x.id === 'c'), true);
  assert.equal(board.P2.some((x) => x.id === 'b'), true);
});

test('红线：输出无评分数字（urgent 是内部权重档，非用户可见分数）', () => {
  const r = priorityOf({ window: 'today' });
  assert.ok(!('score' in r));
  assert.ok(r.why.every((w) => !/分|%/.test(w)));
});
