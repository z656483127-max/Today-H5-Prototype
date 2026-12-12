// P1 复盘/统计（2026-12-12）：周期纯计算验收 —— 周（周一起点）/自然月/跨周跨月跨年/时区日界/趋势窗口。
// 隔离：纯函数，零 IO；时间戳固定写死，不读真实时钟、不碰环境变量。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  TREND_WINDOWS, daysBetween, isValidDay, previousWindow, resolveWindow,
  shiftDay, weekStartOf, weekdayLabelOf, windowsEndingAt,
} from './period.js';

const SH = 'Asia/Shanghai';
const at = (iso) => Date.parse(iso);

test('周窗口：周一为起点、周日为终点、恒 7 天，标签是起止日', () => {
  // 2026-12-10 是周四（+08:00）
  const window = resolveWindow('week', at('2026-12-10T10:00:00+08:00'), SH);
  assert.equal(window.kind, 'week');
  assert.equal(window.startDay, '2026-12-07'); // 周一
  assert.equal(window.endDay, '2026-12-13'); // 周日
  assert.equal(window.days.length, 7);
  assert.deepEqual(window.days, ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
  assert.equal(window.label, '2026-12-07 ~ 2026-12-13');
  assert.equal(window.labelOf, '本周');
});

test('跨周边界：周日 23:59 属本周，周一 00:00 属下一周（业务时区）', () => {
  const sunday = resolveWindow('week', at('2026-12-13T23:59:00+08:00'), SH);
  assert.equal(sunday.startDay, '2026-12-07');
  assert.equal(sunday.endDay, '2026-12-13');
  const monday = resolveWindow('week', at('2026-12-14T00:00:00+08:00'), SH);
  assert.equal(monday.startDay, '2026-12-14');
  assert.equal(monday.endDay, '2026-12-20');
});

test('UTC 时间戳按业务时区折日：12-13T16:30Z = 12-14 00:30(+08)，归下一周而不是本周', () => {
  const sh = resolveWindow('week', at('2026-12-13T16:30:00Z'), SH);
  assert.equal(sh.startDay, '2026-12-14');
  const utc = resolveWindow('week', at('2026-12-13T16:30:00Z'), 'UTC');
  assert.equal(utc.startDay, '2026-12-07'); // UTC 还是周日 → 本周
  assert.equal(utc.endDay, '2026-12-13');
});

test('跨年周：2026-12-31 所在周 2026-12-28 ~ 2027-01-03', () => {
  const window = resolveWindow('week', at('2026-12-31T20:00:00+08:00'), SH);
  assert.equal(window.startDay, '2026-12-28');
  assert.equal(window.endDay, '2027-01-03');
  assert.equal(window.days.length, 7);
  assert.deepEqual(window.days.slice(-2), ['2027-01-02', '2027-01-03']);
});

test('月窗口：自然月首末日、天数正确（含平年/闰年 2 月）', () => {
  const dec = resolveWindow('month', at('2026-12-10T10:00:00+08:00'), SH);
  assert.equal(dec.startDay, '2026-12-01');
  assert.equal(dec.endDay, '2026-12-31');
  assert.equal(dec.days.length, 31);
  assert.equal(dec.labelOf, '本月');
  const feb = resolveWindow('month', at('2026-02-10T10:00:00+08:00'), SH);
  assert.equal(feb.endDay, '2026-02-28');
  assert.equal(feb.days.length, 28);
  const leapFeb = resolveWindow('month', at('2028-02-10T10:00:00+08:00'), SH);
  assert.equal(leapFeb.endDay, '2028-02-29');
  assert.equal(leapFeb.days.length, 29);
  const jan = resolveWindow('month', at('2027-01-31T23:59:00+08:00'), SH);
  assert.equal(jan.startDay, '2027-01-01');
  assert.equal(jan.endDay, '2027-01-31');
});

test('上一窗口：周按 7 天退、月按日历月退（含 12 月→11 月、1 月→上一年 12 月）', () => {
  const week = resolveWindow('week', at('2026-12-10T10:00:00+08:00'), SH);
  const prevWeek = previousWindow(week, 1);
  assert.equal(prevWeek.startDay, '2026-11-30');
  assert.equal(prevWeek.endDay, '2026-12-06');
  const prevMonth = previousWindow(resolveWindow('month', at('2026-12-10T10:00:00+08:00'), SH), 1);
  assert.equal(prevMonth.startDay, '2026-11-01');
  assert.equal(prevMonth.endDay, '2026-11-30');
  const janPrev = previousWindow(resolveWindow('month', at('2027-01-10T10:00:00+08:00'), SH), 1);
  assert.equal(janPrev.startDay, '2026-12-01');
  assert.equal(janPrev.endDay, '2026-12-31');
  const twoBack = previousWindow(resolveWindow('month', at('2026-03-15T10:00:00+08:00'), SH), 2);
  assert.equal(twoBack.startDay, '2026-01-01');
  assert.equal(twoBack.endDay, '2026-01-31');
});

test('趋势窗口：周报 8 周（升序、当前在最后）、月报 6 个月，首尾相接无空洞', () => {
  assert.equal(TREND_WINDOWS.week, 8);
  assert.equal(TREND_WINDOWS.month, 6);
  const week = resolveWindow('week', at('2026-12-10T10:00:00+08:00'), SH);
  const weeks = windowsEndingAt(week, TREND_WINDOWS.week);
  assert.equal(weeks.length, 8);
  assert.equal(weeks[7].startDay, '2026-12-07');
  assert.equal(weeks[0].startDay, shiftDay('2026-12-07', -49));
  for (let i = 1; i < weeks.length; i += 1) assert.equal(weeks[i].startDay, shiftDay(weeks[i - 1].startDay, 7));
  const month = resolveWindow('month', at('2026-12-10T10:00:00+08:00'), SH);
  const months = windowsEndingAt(month, TREND_WINDOWS.month);
  assert.equal(months.length, 6);
  assert.deepEqual(months.map((w) => w.startDay), ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
  assert.equal(months[5].endDay, '2026-12-31');
  assert.equal(months[5].startDay, month.startDay);
});

test('日键工具：严格校验、加减、星期、周起点、区间；非法入参不抛错且返回空', () => {
  assert.equal(isValidDay('2026-12-07'), true);
  assert.equal(isValidDay('2026-02-30'), false);
  assert.equal(isValidDay('2026-2-7'), false);
  assert.equal(isValidDay(null), false);
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('2026-01-01', -1), '2025-12-31');
  assert.equal(shiftDay('bad', 1), null);
  assert.equal(weekStartOf('2026-12-13'), '2026-12-07'); // 周日 → 本周一
  assert.equal(weekStartOf('2026-12-07'), '2026-12-07'); // 周一 → 自己
  assert.equal(weekdayLabelOf('2026-12-07'), '周一');
  assert.equal(weekdayLabelOf('2026-12-13'), '周日');
  assert.deepEqual(daysBetween('2026-12-07', '2026-12-09'), ['2026-12-07', '2026-12-08', '2026-12-09']);
  assert.deepEqual(daysBetween('2026-12-09', '2026-12-07'), []);
  assert.deepEqual(windowsEndingAt(null, 8), []);
  assert.equal(previousWindow(null), null);
  assert.throws(() => resolveWindow('day', Date.now(), SH), /week\|month/);
});
