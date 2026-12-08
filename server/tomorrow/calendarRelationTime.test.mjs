// D7 时间锚验收
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarRelationOf, withCalendarRelation } from './calendarRelationTime.js';

const NOW = new Date(2026, 11, 1, 12, 0, 0).getTime(); // 2026-12-01 12:00 本地

test('今天：relation=today, offset=0', () => {
  const r = calendarRelationOf(new Date(2026, 11, 1, 18, 0, 0).getTime(), NOW);
  assert.equal(r.relation, 'today');
  assert.equal(r.dayOffset, 0);
  assert.equal(r.daysLabel, '今天');
});

test('未来：明天=offset 1；一周后=offset 7', () => {
  assert.equal(calendarRelationOf(new Date(2026, 11, 2, 9, 0, 0).getTime(), NOW).dayOffset, 1);
  assert.equal(calendarRelationOf(new Date(2026, 11, 8, 9, 0, 0).getTime(), NOW).dayOffset, 7);
  assert.equal(calendarRelationOf(new Date(2026, 11, 2, 9, 0, 0).getTime(), NOW).relation, 'future');
});

test('过去：昨天=offset -1；按本地日历日算（不是 24h 整点）', () => {
  const r = calendarRelationOf(new Date(2026, 11, 0, 23, 0, 0).getTime(), NOW); // 11-30 23:00
  assert.equal(r.relation, 'past');
  assert.equal(r.dayOffset, -1);
  assert.equal(r.daysLabel, '1 天前');
});

test('无日期/非法：unknown 不编', () => {
  assert.equal(calendarRelationOf(null, NOW).relation, 'unknown');
  assert.equal(calendarRelationOf('', NOW).relation, 'unknown');
  assert.equal(calendarRelationOf('不是日期', NOW).relation, 'unknown');
});

test('批量 additive：不改原字段', () => {
  const out = withCalendarRelation([{ id: 'a', dueAt: new Date(2026, 11, 2, 9, 0, 0).getTime() }, { id: 'b' }], NOW);
  assert.equal(out[0].id, 'a');
  assert.equal(out[0].calendarRelation, 'future');
  assert.equal(out[0].calendarDayOffset, 1);
  assert.equal(out[1].calendarRelation, 'unknown');
});
