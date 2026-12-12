// P1 习惯/目标（2026-12-12）：纯计算单测 —— 日键、streak、热力图、目标进度、入参校验。
// 不碰库、不读 env：这些规则是产品口径，锁在这里（改口径必须先改这些用例）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CHECKIN_WINDOW_DAYS, HEATMAP_DAYS, checkinDayError, checkedOn, heatmapOf, isValidDay,
  recentDays, shiftDay, streakOf, uniqDays, validateHabitCreate, validateHabitPatch, weekCountOf,
} from './calc.js';
import { daysLeftOf, progressOf, validateGoalCreate, validateGoalPatch } from './progress.js';

const TODAY = '2026-12-12';
const day = (n) => shiftDay(TODAY, n);

test('日键：只认真实存在的 YYYY-MM-DD（2026-02-30 不算，闰日算）', () => {
  for (const good of ['2026-12-12', '2026-01-01', '2028-02-29', '2026-12-31']) assert.equal(isValidDay(good), true, good);
  for (const bad of ['2026-02-30', '2026-13-01', '2026-1-1', '2026/12/12', '20261212', '', null, 20261212, undefined]) {
    assert.equal(isValidDay(bad), false, String(bad));
  }
});

test('日键加减：跨月/跨年/闰日都按日历走，非法入参返回 null', () => {
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftDay('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftDay('2028-03-01', -1), '2028-02-29'); // 闰年
  assert.equal(shiftDay('2028-02-28', 1), '2028-02-29');
  assert.equal(shiftDay('2026-12-12', 0), '2026-12-12');
  assert.equal(shiftDay('2026-02-30', 1), null);
  assert.equal(shiftDay('2026-12-12', 1.5), null);
});

test('recentDays / heatmap：恒 90 格、升序、首尾正确、checked 与打卡集一致', () => {
  const days = recentDays(TODAY);
  assert.equal(days.length, HEATMAP_DAYS);
  assert.equal(days[0], day(-89));
  assert.equal(days[days.length - 1], TODAY);
  assert.deepEqual(recentDays('2026-02-30'), []);

  const checkins = [TODAY, day(-1), day(-2), day(-90), '2026-02-30', '2027-01-01'];
  const map = heatmapOf(checkins, TODAY);
  assert.equal(map.length, 90);
  assert.equal(map[map.length - 1].day, TODAY);
  assert.equal(map[map.length - 1].checked, true);
  assert.equal(map[map.length - 2].checked, true);
  assert.equal(map[0].checked, false); // day(-89) 没打；day(-90) 在窗口外
  const checked = map.filter((item) => item.checked).map((item) => item.day);
  assert.deepEqual(checked, [day(-2), day(-1), TODAY]);
  // 升序（字符串比较即可，YYYY-MM-DD 字典序 = 日序）
  assert.deepEqual(days, [...days].sort());
});

test('uniqDays：去重、剔除非法日、升序', () => {
  assert.deepEqual(uniqDays([TODAY, day(-1), TODAY, '2026-02-30', 42, null]), [day(-1), TODAY].sort());
  assert.deepEqual(uniqDays(null), []);
  assert.deepEqual(uniqDays('2026-12-12'), []);
});

test('streak：今天已打卡 = 连到昨天；重复日只算一天', () => {
  assert.equal(streakOf([], TODAY), 0);
  assert.equal(streakOf([TODAY], TODAY), 1);
  assert.equal(streakOf([TODAY, day(-1), day(-2)], TODAY), 3);
  assert.equal(streakOf([TODAY, TODAY, day(-1)], TODAY), 2);
});

test('streak：今天还没打卡不清零（以昨天为终点），昨天也没打才归零', () => {
  assert.equal(streakOf([day(-1)], TODAY), 1);
  assert.equal(streakOf([day(-1), day(-2), day(-3)], TODAY), 3);
  assert.equal(streakOf([day(-2), day(-3)], TODAY), 0);
  assert.equal(streakOf([day(-2)], TODAY), 0);
});

test('streak：断档即止；未来日与非法日不计', () => {
  assert.equal(streakOf([TODAY, day(-1), day(-3)], TODAY), 2);
  assert.equal(streakOf([shiftDay(TODAY, 1)], TODAY), 0);
  assert.equal(streakOf([shiftDay(TODAY, 2), TODAY], TODAY), 1);
  assert.equal(streakOf(['2026-02-30', TODAY], TODAY), 1);
});

test('streak：跨月 / 跨年 / 闰日连续都算连续', () => {
  assert.equal(streakOf(['2026-03-01', '2026-02-28', '2026-02-27'], '2026-03-01'), 3);
  assert.equal(streakOf(['2027-01-01', '2026-12-31', '2026-12-30'], '2027-01-01'), 3);
  assert.equal(streakOf(['2028-03-01', '2028-02-29', '2028-02-28'], '2028-03-01'), 3);
  assert.equal(streakOf(['2028-03-01', '2028-02-27'], '2028-03-01'), 1);
});

test('checkedOn / weekCountOf：近 7 天窗口（含今天），窗口外不算', () => {
  const checkins = [TODAY, day(-6), day(-7), day(-8)];
  assert.equal(checkedOn(checkins, TODAY), true);
  assert.equal(checkedOn(checkins, day(-1)), false);
  assert.equal(checkedOn(checkins, '2026-02-30'), false);
  assert.equal(weekCountOf(checkins, TODAY), 2); // today 与 day(-6)
  assert.equal(weekCountOf([], TODAY), 0);
});

test('打卡窗口：今天与最近 90 天可打卡，明天/更早/非法日拒绝', () => {
  assert.equal(checkinDayError(TODAY, TODAY), null);
  assert.equal(checkinDayError(day(-1), TODAY), null);
  assert.equal(checkinDayError(day(-(CHECKIN_WINDOW_DAYS - 1)), TODAY), null);
  assert.match(checkinDayError(day(-CHECKIN_WINDOW_DAYS), TODAY), /最近 90 天/);
  assert.match(checkinDayError(shiftDay(TODAY, 1), TODAY), /未来/);
  assert.match(checkinDayError('2026-02-30', TODAY), /YYYY-MM-DD/);
  assert.match(checkinDayError(TODAY, '2026-02-30'), /业务日/);
});

test('习惯入参：name 1–40 字、frequency 默认 daily 且只能是 daily/weekly', () => {
  assert.deepEqual(validateHabitCreate({ name: '  早起  ' }), { ok: true, value: { name: '早起', frequency: 'daily' } });
  assert.deepEqual(validateHabitCreate({ name: '跑步', frequency: 'weekly' }), { ok: true, value: { name: '跑步', frequency: 'weekly' } });
  for (const bad of [null, [], {}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(41) }, { name: 42 }, { name: '跑步', frequency: 'monthly' }]) {
    const result = validateHabitCreate(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.code, 'habit.invalid_input');
    assert.ok(result.message);
  }
});

test('习惯 PATCH：至少一个可改字段；未提供的字段不动', () => {
  assert.deepEqual(validateHabitPatch({ name: '晨跑' }), { ok: true, value: { name: '晨跑' } });
  assert.deepEqual(validateHabitPatch({ frequency: 'weekly' }), { ok: true, value: { frequency: 'weekly' } });
  for (const bad of [null, {}, { name: '' }, { frequency: 'hourly' }]) {
    const result = validateHabitPatch(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.code, 'habit.invalid_input');
  }
});

test('目标进度：0 / 部分 / 完成 / 超额；pct 四舍五入且封顶 100', () => {
  assert.deepEqual(progressOf({ target: 100, current: 0 }), { ratio: 0, pct: 0, remaining: 100, done: false, over: false });
  assert.deepEqual(progressOf({ target: 100, current: 30 }), { ratio: 0.3, pct: 30, remaining: 70, done: false, over: false });
  assert.equal(progressOf({ target: 3, current: 1 }).pct, 33);
  assert.equal(progressOf({ target: 3, current: 2 }).pct, 67);
  assert.deepEqual(progressOf({ target: 100, current: 100 }), { ratio: 1, pct: 100, remaining: 0, done: true, over: false });
  const over = progressOf({ target: 100, current: 130 });
  assert.equal(over.pct, 100);
  assert.equal(over.ratio, 1);
  assert.equal(over.done, true);
  assert.equal(over.over, true);
  assert.equal(over.remaining, 0);
  // 浮点尾巴不泄漏到 remaining：0.3 而不是 0.29999999999999993
  assert.equal(progressOf({ target: 10, current: 9.7 }).remaining, 0.3);
  // 非法 target 退化为未开始，不抛错
  assert.deepEqual(progressOf({ target: 0, current: 5 }), { ratio: 0, pct: 0, remaining: 0, done: false, over: false });
  assert.deepEqual(progressOf(), { ratio: 0, pct: 0, remaining: 0, done: false, over: false });
});

test('目标剩余天数：无截止日 null、今天 0、未来正数、过期负数、非法 null', () => {
  assert.equal(daysLeftOf(null, TODAY), null);
  assert.equal(daysLeftOf('', TODAY), null);
  assert.equal(daysLeftOf(TODAY, TODAY), 0);
  assert.equal(daysLeftOf(day(10), TODAY), 10);
  assert.equal(daysLeftOf(day(-1), TODAY), -1);
  assert.equal(daysLeftOf('2026-02-30', TODAY), null);
  assert.equal(daysLeftOf(day(3), '2026-02-30'), null);
});

test('目标入参：target 必须 (0,1e9]、current ≥ 0、unit/deadline 可空且校验', () => {
  assert.deepEqual(validateGoalCreate({ name: '读书', target: 12 }), {
    ok: true, value: { name: '读书', target: 12, current: 0, unit: null, deadline: null },
  });
  assert.deepEqual(validateGoalCreate({ name: '存钱', target: 10000, current: 2500, unit: '元', deadline: '2027-01-31' }), {
    ok: true, value: { name: '存钱', target: 10000, current: 2500, unit: '元', deadline: '2027-01-31' },
  });
  const bads = [
    null, [], {}, { name: 'x' }, { name: 'x', target: 0 }, { name: 'x', target: -1 },
    { name: 'x', target: 'abc' }, { name: 'x', target: 1e9 + 1 }, { name: 'x', target: 10, current: -1 },
    { name: 'x', target: 10, unit: 'x'.repeat(13) }, { name: 'x', target: 10, deadline: '2026-02-30' },
    { name: 'x'.repeat(41), target: 10 },
  ];
  for (const bad of bads) {
    const result = validateGoalCreate(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.code, 'goal.invalid_input');
  }
});

test('目标 PATCH：任意子集，至少一个；null 可清空 unit/deadline', () => {
  assert.deepEqual(validateGoalPatch({ current: 5 }), { ok: true, value: { current: 5 } });
  assert.deepEqual(validateGoalPatch({ unit: null, deadline: null }), { ok: true, value: { unit: null, deadline: null } });
  for (const bad of [null, {}, { target: 0 }, { current: -1 }, { deadline: '2026-02-30' }, { name: '' }]) {
    const result = validateGoalPatch(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.code, 'goal.invalid_input');
  }
});
