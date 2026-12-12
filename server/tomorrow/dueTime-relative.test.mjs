// dueTime 相对时间（契约测试，2026-12-12）：把「一分钟后/N分钟后/半小时后/N小时后」算成 from-now。
import test from 'node:test';
import assert from 'node:assert/strict';
import { dueOf } from './dueTime.js';

const BASE = Date.UTC(2026, 11, 12, 9, 0, 0); // 基准时刻（本地时区口径，只验相对差）

test('一分钟后 → base + 60s，precision=minute', () => {
  const r = dueOf('一分钟后提醒我睡觉', BASE);
  assert.equal(r.dueAt, BASE + 60_000);
  assert.equal(r.precision, 'minute');
  assert.ok(r.graceUntil > r.dueAt);
});

test('10分钟后 / 两小时后 / 半小时后', () => {
  assert.equal(dueOf('10分钟后', BASE).dueAt, BASE + 10 * 60_000);
  assert.equal(dueOf('两小时后', BASE).dueAt, BASE + 2 * 3_600_000);
  assert.equal(dueOf('半小时后', BASE).dueAt, BASE + 30 * 60_000);
});

test('相对时间优先于日词：「一分钟后」不落到日历解析', () => {
  const r = dueOf('一分钟后提醒我睡觉', BASE);
  assert.notEqual(r.precision, 'day');
  assert.notEqual(r.precision, 'week');
});

test('不编造：没有时间词仍返回 null', () => {
  const r = dueOf('提醒我睡觉', BASE);
  assert.equal(r.dueAt, null);
});

test('既有日词不受影响（回归）', () => {
  const r = dueOf('明天下午三点', BASE);
  assert.ok(r.dueAt != null);
  assert.equal(new Date(r.dueAt).getHours(), 15);
});
