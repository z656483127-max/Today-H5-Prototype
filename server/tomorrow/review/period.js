// P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：周期纯计算【shared-contract】。
//
// 口径（产品定死，单测锁住）：
//   · 周 = 周一 00:00 ~ 周日 23:59（业务日）；月 = 自然月；
//   · 业务日界唯一来源 = server/tomorrow/businessDay.js#businessDayKey（默认 Asia/Shanghai，
//     TOMORROW_BUSINESS_TZ 可覆盖）；本模块只做「日键」上的日历运算，不直接读 env、不碰 IO；
//   · 窗口用业务日字符串表示：startDay/endDay/days 全部是 YYYY-MM-DD，跨周/跨月边界可纯函数验证。
//
// 为什么不用 epoch ms 比较：时区日界在不同业务时区下不是固定的 86400000 偏移（DST 时区会出现 23/25 小时）；
// 先把时间戳折成业务日键（businessDay.js 负责），再在日键上比较，跨周/跨月的边界就只剩字符串比较。
import { businessDayKey } from '../businessDay.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const WEEKDAY_LABELS = Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);

// 趋势窗口数：周报看最近 8 周（含本周），月报看最近 6 个月（含本月）。
export const TREND_WINDOWS = Object.freeze({ week: 8, month: 6 });
export const WINDOW_KINDS = Object.freeze(['week', 'month']);

/** 严格日键：YYYY-MM-DD 且是真实日历日（2026-02-30 不算）。 */
export function isValidDay(value) {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value;
}

/** 日键加减（按 UTC 日算：日键本身是日历日，不涉及时区偏移）。非法入参返回 null。 */
export function shiftDay(day, delta) {
  if (!isValidDay(day)) return null;
  const step = Number(delta);
  if (!Number.isSafeInteger(step)) return null;
  return new Date(Date.parse(day + 'T00:00:00Z') + step * DAY_MS).toISOString().slice(0, 10);
}

/** 日键的星期（0=周日 … 6=周六）。非法返回 null。 */
export function weekdayOf(day) {
  if (!isValidDay(day)) return null;
  return new Date(day + 'T00:00:00Z').getUTCDay();
}

/** 中文星期标签（热力图/每日明细展示用）；非法日返回 ''。 */
export function weekdayLabelOf(day) {
  const weekday = weekdayOf(day);
  return weekday === null ? '' : WEEKDAY_LABELS[weekday];
}

/** 该日所在周的周一（Today 口径：周一为一周起点）。 */
export function weekStartOf(day) {
  if (!isValidDay(day)) return null;
  const weekday = weekdayOf(day);
  return shiftDay(day, -((weekday + 6) % 7));
}

/** 升序日键列表 [startDay..endDay]；非法/反向返回 []。 */
export function daysBetween(startDay, endDay) {
  if (!isValidDay(startDay) || !isValidDay(endDay) || startDay > endDay) return [];
  const days = [];
  let cursor = startDay;
  // 上限防御：日键窗口最大按 5 年算（1826 天），超出视为非法，避免死循环。
  for (let i = 0; cursor && cursor <= endDay && i <= 1826; i += 1) {
    days.push(cursor);
    cursor = shiftDay(cursor, 1);
  }
  return days;
}

function monthStartOf(day) {
  return day.slice(0, 8) + '01';
}

function nextMonthStartOf(day) {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return month === 12 ? String(year + 1) + '-01-01' : String(year) + '-' + String(month + 1).padStart(2, '0') + '-01';
}

function monthWindowOf(day) {
  const startDay = monthStartOf(day);
  const endDay = shiftDay(nextMonthStartOf(day), -1);
  return { kind: 'month', startDay, endDay, days: daysBetween(startDay, endDay) };
}

function weekWindowOf(day) {
  const startDay = weekStartOf(day);
  const endDay = shiftDay(startDay, 6);
  return { kind: 'week', startDay, endDay, days: daysBetween(startDay, endDay) };
}

function withMeta(window) {
  return {
    ...window,
    label: window.startDay + ' ~ ' + window.endDay,
    labelOf: window.kind === 'week' ? '本周' : '本月',
  };
}

/**
 * 解析 now 所在的周/月窗口。
 * @param {'week'|'month'} kind
 * @param {number} nowMs epoch ms（调用方传入；非法回落到 Date.now）
 * @param {string} zone 业务时区
 * @returns {{kind, startDay, endDay, days, label, labelOf}}
 */
export function resolveWindow(kind, nowMs = Date.now(), zone) {
  if (!WINDOW_KINDS.includes(kind)) throw new Error('review kind must be week|month');
  const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const day = businessDayKey(at, zone);
  const window = kind === 'week' ? weekWindowOf(day) : monthWindowOf(day);
  return withMeta(window);
}

/** 给定窗口之前的第 steps 个同类型窗口（steps=1 = 上一个）。 */
export function previousWindow(window, steps = 1) {
  if (!window || !isValidDay(window.startDay)) return null;
  const count = Number(steps);
  if (!Number.isSafeInteger(count) || count < 1) return null;
  if (window.kind === 'month') {
    let day = window.startDay;
    for (let i = 0; i < count; i += 1) day = shiftDay(monthStartOf(day), -1);
    return withMeta(monthWindowOf(monthStartOf(day)));
  }
  return withMeta(weekWindowOf(shiftDay(window.startDay, -7 * count)));
}

/**
 * 以 window 结尾、共 count 个同类型窗口，升序返回（最后一个 = window 本身）。
 * 周报默认 8 周、月报默认 6 个月。
 */
export function windowsEndingAt(window, count = TREND_WINDOWS[window && window.kind] || 8) {
  const size = Number(count);
  if (!window || !Number.isSafeInteger(size) || size < 1) return [];
  const list = [window];
  for (let i = 1; i < size; i += 1) list.unshift(previousWindow(window, i));
  return list;
}

/** 窗口的展示标签：kind 已知时给「本周/本月」；否则给区间。 */
export function windowLabel(window) {
  return window ? window.startDay + ' ~ ' + window.endDay : '';
}
