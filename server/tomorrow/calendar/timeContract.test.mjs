// Phase 1 确定性时间契约测试（server/tomorrow/calendar/timeContract.js）—— task-32 补完版。
// 口径（已与 Lead / CALENDAR-REMINDER-CONTRACT 对齐）：
//   · start 必须严格晚于 now：start <= now → TIME_IN_PAST；end >= start（相等允许）；endIso 可空。
//   · 全天 start 必须是 timeZone（默认 Asia/Shanghai）当地 00:00:00.000；全天只允许 0 分钟提醒。
//   · reminders：最多 5 条、整数 0–10080、不重复（与 reminders.js 上限对齐）→
//     REMINDER_TOO_MANY / REMINDER_OUT_OF_RANGE / REMINDER_INVALID / REMINDER_DUPLICATE / ALL_DAY_REMINDER_BEFORE_DAY_START。
//   · 提醒触发时刻 fireAt = startMs - minutesBefore*60000 必须严格晚于 now：fireAt <= now → REMINDER_FIRE_TIME_PAST。
//     新建（validateNewSchedule）逐条校验；patch 仅在触及 start / reminders / allDay 时按合并最终态校验
//     （仅改 title/location/repeat/end 的过期事件仍允许；最终 reminders 为空 → 无 fireAt）。
//   · 巨大有限 now（1e20 / 8.64e15+1）→ NOW_INVALID，不抛 RangeError；非法日期不滚动；斜杠格式/自然语言拒绝；
//     小数秒（naive 或显式偏移）接受并确定性解析；非默认 timeZone 按 IANA 时区解析（与本机 TZ 无关）。
//   · 新增助手：resolveNowInstant / validateReminderFireTimes / reminderFireAtMs；常量 REMINDER_MAX_COUNT / REMINDER_MAX_MINUTES。
// 另用子进程切换 TZ 跑同一组断言，证明结果与本机时区无关（不依赖 Date 的 host-local 解析）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import timeContract, {
  DEFAULT_TIME_ZONE,
  REMINDER_MAX_COUNT,
  REMINDER_MAX_MINUTES,
  errorCode,
  resolveNowInstant,
  reminderFireAtMs,
  validateReminderFireTimes,
  validateNewSchedule,
  validateSchedulePatch,
  validateReminderOffsets,
} from './timeContract.js';
import {
  REMINDER_MAX_COUNT as REMINDERS_MAX_COUNT,
  REMINDER_MAX_MINUTES as REMINDERS_MAX_MINUTES,
} from './reminders.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE_URL = pathToFileURL(path.join(HERE, 'timeContract.js')).href;

// 固定 now：2026-12-17 12:00:00 Asia/Shanghai（= 2026-12-17T04:00:00Z）。
const NOW_ISO = '2026-12-17T12:00:00+08:00';
const NOW_UTC_ISO = '2026-12-17T04:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
assert.equal(NOW_MS, Date.UTC(2026, 11, 17, 4, 0, 0, 0), '固定 now 的 UTC 值');
assert.equal(Date.parse(NOW_UTC_ISO), NOW_MS);

// 远未来起点：容纳 10080 分钟（7 天）提前量而不触发 fireAt<=now。
const FAR_START = '2027-01-10T09:00:00+08:00';
const FAR_START_ISO = '2027-01-10T01:00:00.000Z';

const NEW_KEYS = ['allDay', 'endIso', 'ok', 'reminders', 'startIso', 'startMs'];
const PATCH_KEYS = ['allDay', 'endIso', 'ok', 'patch', 'reminders', 'startIso', 'startMs'];
const ERROR_KEYS = ['code', 'message', 'ok'];
const FIRE_HELPER_KEYS = ['fireAts', 'ok'];
const FIRE_ITEM_KEYS = ['fireAt', 'fireAtIso', 'minutesBefore'];

function expectError(result, code) {
  assert.ok(result && typeof result === 'object', '失败结果必须是对象');
  assert.equal(result.ok, false, '应拒绝但返回了 ok：' + JSON.stringify(result));
  assert.equal(result.code, code);
  assert.equal(errorCode[code], code, 'code 必须登记在 errorCode');
  assert.equal(typeof result.message, 'string');
  assert.ok(result.message.length > 0, 'message 必须非空');
  assert.deepEqual(Object.keys(result).sort(), ERROR_KEYS);
  return result;
}

function expectNewOk(result) {
  assert.equal(result.ok, true, result.ok ? '' : result.code + ': ' + result.message);
  assert.deepEqual(Object.keys(result).sort(), NEW_KEYS);
  return result;
}

function expectPatchOk(result) {
  assert.equal(result.ok, true, result.ok ? '' : result.code + ': ' + result.message);
  assert.deepEqual(Object.keys(result).sort(), PATCH_KEYS);
  return result;
}

function expectReminderOk(result) {
  assert.equal(result.ok, true, result.ok ? '' : result.code + ': ' + result.message);
  assert.deepEqual(Object.keys(result).sort(), ['ok', 'reminders']);
  return result;
}

function expectFireOk(result) {
  assert.equal(result.ok, true, result.ok ? '' : result.code + ': ' + result.message);
  assert.deepEqual(Object.keys(result).sort(), FIRE_HELPER_KEYS);
  for (const item of result.fireAts) assert.deepEqual(Object.keys(item).sort(), FIRE_ITEM_KEYS);
  return result;
}

function expectNowOk(result) {
  assert.equal(result.ok, true, result.ok ? '' : result.code + ': ' + result.message);
  assert.deepEqual(Object.keys(result).sort(), ['iso', 'ms', 'ok']);
  return result;
}

// 未来定时事件视图（eventView 形状）：2026-12-18 09:00–10:00 Asia/Shanghai（= 01:00–02:00Z）。
// 相对 NOW_MS 提前量上限：start - now = 21h = 1260 分钟（1260 → fireAt===now；1259 → 04:01Z 未来；1261 → 03:59Z 过去）。
const FUTURE_EVENT = Object.freeze({
  id: 'cal-future', title: '周会', start: '2026-12-18T01:00:00.000Z', end: '2026-12-18T02:00:00.000Z',
  allDay: false, location: null, repeat: null, reminders: Object.freeze([60, 10]),
});
// 已过期定时事件：2026-12-16 09:00–10:00 Asia/Shanghai（= 01:00–02:00Z）。
const PAST_EVENT = Object.freeze({
  id: 'cal-past', title: '旧日程', start: '2026-12-16T01:00:00.000Z', end: '2026-12-16T02:00:00.000Z',
  allDay: false, location: null, repeat: null, reminders: Object.freeze([15]),
});
// 已过期定时事件（无 end、无提醒）：可安全改到未来做改期测试。
const PAST_NO_REMINDERS = Object.freeze({
  id: 'cal-past-clean', title: '旧日程无提醒', start: '2026-12-16T01:00:00.000Z', end: null,
  allDay: false, location: null, repeat: null, reminders: Object.freeze([]),
});
// 未来全天事件：2026-12-18 00:00 Asia/Shanghai（= 2026-12-17T16:00:00Z）。
const ALL_DAY_FUTURE = Object.freeze({
  id: 'cal-allday', title: '纪念日', start: '2026-12-17T16:00:00.000Z', end: '2026-12-18T16:00:00.000Z',
  allDay: true, location: null, repeat: null, reminders: Object.freeze([]),
});
const ALL_DAY_FUTURE_ZERO = Object.freeze({
  id: 'cal-allday-zero', title: '全天准点提醒', start: '2026-12-17T16:00:00.000Z', end: null,
  allDay: true, location: null, repeat: null, reminders: Object.freeze([0]),
});
// 已过期全天事件：2026-12-16 00:00 Asia/Shanghai（= 2026-12-15T16:00:00Z）；空提醒 → 可切 allDay。
const ALL_DAY_PAST = Object.freeze({
  id: 'cal-allday-past', title: '旧全天', start: '2026-12-15T16:00:00.000Z', end: null,
  allDay: true, location: null, repeat: null, reminders: Object.freeze([]),
});
// 已过期全天事件（带 0 分钟提醒）：patch 触及 allDay 时最终 fireAt 已过去 → REMINDER_FIRE_TIME_PAST。
const ALL_DAY_PAST_ZERO = Object.freeze({
  id: 'cal-allday-past-zero', title: '旧全天带准点', start: '2026-12-15T16:00:00.000Z', end: null,
  allDay: true, location: null, repeat: null, reminders: Object.freeze([0]),
});

// 2026-12-17T04:10:00Z（= 12:10+08）：比 NOW 晚 10 分钟，用于 fireAt 边界（提前 10 分钟 → fireAt===now）。
const NEAR_EVENT = Object.freeze({
  id: 'cal-near', title: '十分钟后', start: '2026-12-17T04:10:00.000Z', end: null,
  allDay: false, location: null, repeat: null, reminders: Object.freeze([]),
});

// ---------------------------------------------------------------------------
// 常量 / errorCode / 默认导出
// ---------------------------------------------------------------------------

test('errorCode 常量冻结、键值一致；提醒上限常量与 reminders.js 对齐（5 条 / 10080 分钟）', () => {
  assert.equal(DEFAULT_TIME_ZONE, 'Asia/Shanghai');
  assert.equal(Object.isFrozen(errorCode), true);
  for (const [key, value] of Object.entries(errorCode)) assert.equal(key, value);
  for (const required of [
    'TIME_MISSING', 'TIME_INVALID', 'TIME_IN_PAST',
    'ALL_DAY_TIME_INVALID', 'ALL_DAY_REMINDER_BEFORE_DAY_START',
    'END_BEFORE_START', 'REMINDER_INVALID', 'REMINDER_DUPLICATE',
    'REMINDER_TOO_MANY', 'REMINDER_OUT_OF_RANGE', 'REMINDER_FIRE_TIME_PAST',
    'ALL_DAY_INVALID', 'TIMEZONE_INVALID', 'NOW_INVALID', 'EXISTING_INVALID', 'PATCH_INVALID',
  ]) {
    assert.ok(Object.hasOwn(errorCode, required), '缺少错误码 ' + required);
  }
  // 与 calendar/reminders.js 的上限契约完全一致（防两套口径漂移）。
  assert.equal(REMINDER_MAX_COUNT, 5);
  assert.equal(REMINDER_MAX_MINUTES, 10080);
  assert.equal(REMINDER_MAX_COUNT, REMINDERS_MAX_COUNT);
  assert.equal(REMINDER_MAX_MINUTES, REMINDERS_MAX_MINUTES);
});

test('default 导出冻结且包含全部命名导出（新增常量/助手/校验函数）', () => {
  assert.equal(Object.isFrozen(timeContract), true);
  const expected = [
    'DEFAULT_TIME_ZONE', 'REMINDER_MAX_COUNT', 'REMINDER_MAX_MINUTES', 'errorCode',
    'reminderFireAtMs', 'resolveNowInstant', 'validateNewSchedule', 'validateReminderFireTimes',
    'validateReminderOffsets', 'validateSchedulePatch',
  ];
  assert.deepEqual(Object.keys(timeContract).sort(), [...expected].sort());
  assert.equal(timeContract.DEFAULT_TIME_ZONE, DEFAULT_TIME_ZONE);
  assert.equal(timeContract.REMINDER_MAX_COUNT, REMINDER_MAX_COUNT);
  assert.equal(timeContract.REMINDER_MAX_MINUTES, REMINDER_MAX_MINUTES);
  assert.equal(timeContract.errorCode, errorCode);
  assert.equal(timeContract.resolveNowInstant, resolveNowInstant);
  assert.equal(timeContract.reminderFireAtMs, reminderFireAtMs);
  assert.equal(timeContract.validateReminderFireTimes, validateReminderFireTimes);
  assert.equal(timeContract.validateNewSchedule, validateNewSchedule);
  assert.equal(timeContract.validateSchedulePatch, validateSchedulePatch);
  assert.equal(timeContract.validateReminderOffsets, validateReminderOffsets);
});

// ---------------------------------------------------------------------------
// resolveNowInstant / reminderFireAtMs
// ---------------------------------------------------------------------------

test('resolveNowInstant：接受毫秒/Date/ISO/无偏移本地日期时间/纯日期，按 timeZone 确定性解析', () => {
  const fromMs = expectNowOk(resolveNowInstant(NOW_MS));
  assert.equal(fromMs.ms, NOW_MS);
  assert.equal(fromMs.iso, NOW_UTC_ISO);

  assert.equal(expectNowOk(resolveNowInstant(NOW_ISO)).iso, NOW_UTC_ISO);
  assert.equal(expectNowOk(resolveNowInstant(new Date(NOW_MS))).iso, NOW_UTC_ISO);
  // 无偏移字符串按 timeZone（默认 Asia/Shanghai）解释，而不是宿主 TZ。
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17T12:00:00')).iso, NOW_UTC_ISO);
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17 12:00:00.250')).iso, '2026-12-17T04:00:00.250Z');
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17')).iso, '2026-12-16T16:00:00.000Z');
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17', { timeZone: 'Asia/Shanghai' })).iso, '2026-12-16T16:00:00.000Z');

  // 显式 timeZone 参与无偏移解析。
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17T12:00:00', { timeZone: 'UTC' })).iso, '2026-12-17T12:00:00.000Z');
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17', { timeZone: 'UTC' })).iso, '2026-12-17T00:00:00.000Z');
  // America/New_York 2026-12-17 为 EST（UTC-5）。
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17T12:00:00', { timeZone: 'America/New_York' })).iso, '2026-12-17T17:00:00.000Z');
  assert.equal(expectNowOk(resolveNowInstant('2026-12-17', { timeZone: 'America/New_York' })).iso, '2026-12-17T05:00:00.000Z');

  // 省略 / null → Date.now()（同一实现，返回 {ok,ms,iso}）。
  for (const auto of [resolveNowInstant(), resolveNowInstant(null), resolveNowInstant(undefined)]) {
    assert.equal(auto.ok, true);
    assert.equal(typeof auto.ms, 'number');
    assert.ok(Math.abs(auto.ms - Date.now()) < 5000);
    assert.equal(auto.iso, new Date(auto.ms).toISOString());
  }
});

test('resolveNowInstant：非法日期不滚动、斜杠/自然语言拒绝；巨大有限数归 NOW_INVALID 不抛 RangeError', () => {
  // 2027-02-30 / 2027-02-30T09:00 是非法日期 → NOW_INVALID（不滚到 03-02）；斜杠与自然语言拒绝。
  for (const bad of ['2027-02-30', '2027-02-30T09:00', '2027-02-30T09:00:00.000', '2027/03/01 09:00', '明天上午九点', 'tomorrow 9am', '', '   ']) {
    expectError(resolveNowInstant(bad), errorCode.NOW_INVALID);
  }
  // 巨大有限数 / 超出 Date 范围 / 非有限 → NOW_INVALID，不抛 RangeError。
  assert.doesNotThrow(() => resolveNowInstant(1e20));
  for (const bad of [1e20, -1e20, 8.64e15 + 1, -(8.64e15 + 1), NaN, Infinity, -Infinity, new Date(NaN), {}, true, [], [NOW_MS], '99999999-01-01']) {
    expectError(resolveNowInstant(bad), errorCode.NOW_INVALID);
  }
  // Date 可表示边界（±8.64e15）允许。
  const max = 8.64e15;
  assert.equal(expectNowOk(resolveNowInstant(max)).iso, new Date(max).toISOString());
  assert.equal(expectNowOk(resolveNowInstant(-max)).iso, new Date(-max).toISOString());
  // 时区非法可区分。
  expectError(resolveNowInstant(NOW_MS, { timeZone: 'Mars/Olympus' }), errorCode.TIMEZONE_INVALID);
  expectError(resolveNowInstant('2026-12-17T12:00:00', { timeZone: 123 }), errorCode.TIMEZONE_INVALID);
});

test('reminderFireAtMs：fireAt = startMs - minutesBefore*60000（0=准点；非法入参 NaN 不抛错）', () => {
  const startMs = Date.parse('2026-12-17T04:10:00Z');
  assert.equal(reminderFireAtMs(startMs, 0), startMs);
  assert.equal(reminderFireAtMs(startMs, 60), Date.parse('2026-12-17T03:10:00Z'));
  assert.equal(reminderFireAtMs(startMs, 10), NOW_MS);
  assert.equal(reminderFireAtMs(startMs, 10080), startMs - 10080 * 60000);
  assert.equal(reminderFireAtMs(0, 0), 0);
  for (const [badStart, badMinutes] of [
    ['x', 10], [null, 10], [undefined, 10], [NaN, 0], [Infinity, 0], [-Infinity, 0], [1e20, 0],
    [startMs, -1], [startMs, 1.5], [startMs, '10'], [startMs, NaN], [startMs, Infinity], [startMs, null],
  ]) {
    assert.ok(Number.isNaN(reminderFireAtMs(badStart, badMinutes)), String(badStart) + ' / ' + String(badMinutes));
  }
});

// ---------------------------------------------------------------------------
// validateNewSchedule：成功路径与时间解析口径
// ---------------------------------------------------------------------------

test('validateNewSchedule：合法定时日程归一为 UTC ISO、升序提醒且不改入参', () => {
  const input = {
    start: '2026-12-18T09:00:00+08:00',
    end: '2026-12-18T10:30:00+08:00',
    reminders: [30, 5, 0, 60],
    now: NOW_MS,
  };
  const result = expectNewOk(validateNewSchedule(input));
  assert.equal(result.startIso, '2026-12-18T01:00:00.000Z');
  assert.equal(result.endIso, '2026-12-18T02:30:00.000Z');
  assert.equal(result.startMs, Date.parse('2026-12-18T01:00:00Z'));
  assert.equal(result.allDay, false);
  assert.deepEqual(result.reminders, [0, 5, 30, 60]);
  assert.notEqual(result.reminders, input.reminders, '应返回新数组');
  assert.deepEqual(input.reminders, [30, 5, 0, 60], '不得原地排序入参');
  assert.equal(input.start, '2026-12-18T09:00:00+08:00', '不得改写入参');
});

test('validateNewSchedule：本地日期时间/小数秒/纯日期/显式偏移/显式 Z 的时间口径一致（Asia/Shanghai）', () => {
  const cases = [
    ['2026-12-18T09:00', '2026-12-18T01:00:00.000Z'],
    ['2026-12-18 09:00', '2026-12-18T01:00:00.000Z'],
    ['2026-12-18T09:00:00', '2026-12-18T01:00:00.000Z'],
    ['2026-12-18T09:00:00.123', '2026-12-18T01:00:00.123Z'],
    ['2026-12-18 09:00:00.250', '2026-12-18T01:00:00.250Z'],
    ['2026-12-18T09:00:00.123456+08:00', '2026-12-18T01:00:00.123Z'],
    ['2026-12-17T18:00:00.123456-07:00', '2026-12-18T01:00:00.123Z'],
    ['2026-12-18T09:00:00+08:00', '2026-12-18T01:00:00.000Z'],
    ['2026-12-18T09:00:00+0800', '2026-12-18T01:00:00.000Z'],
    ['2026-12-18T01:00:00Z', '2026-12-18T01:00:00.000Z'],
    ['2026-12-17T18:00:00-07:00', '2026-12-18T01:00:00.000Z'],
    ['2026-12-18', '2026-12-17T16:00:00.000Z'],
    ['2026-12-18  ', '2026-12-17T16:00:00.000Z'],
    ['2027-03-01T09:00+08:00', '2027-03-01T01:00:00.000Z'],
    ['2028-02-29T09:00+08:00', '2028-02-29T01:00:00.000Z'],
  ];
  for (const [start, expected] of cases) {
    const result = expectNewOk(validateNewSchedule({ start, now: NOW_MS }));
    assert.equal(result.startIso, expected, start);
    assert.equal(result.startMs, Date.parse(expected), start);
    assert.equal(result.endIso, null, start + ' 未给 end 时 endIso 为 null');
  }
});

test('validateNewSchedule：end 可省略/为 null（endIso:null），end===start 允许', () => {
  for (const end of [undefined, null]) {
    const result = expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00+08:00', end, now: NOW_MS }));
    assert.equal(result.endIso, null);
  }
  const omitted = expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00+08:00', now: NOW_MS }));
  assert.equal('end' in omitted, false, '成功结果不额外暴露 end 键');
  assert.equal(omitted.endIso, null);

  const equalLocal = expectNewOk(validateNewSchedule({
    start: '2026-12-18T09:00:00+08:00', end: '2026-12-18T09:00:00+08:00', now: NOW_MS,
  }));
  assert.equal(equalLocal.endIso, equalLocal.startIso);
  const equalInstant = expectNewOk(validateNewSchedule({
    start: '2026-12-18T09:00:00+08:00', end: '2026-12-18T01:00:00Z', now: NOW_MS,
  }));
  assert.equal(equalInstant.endIso, '2026-12-18T01:00:00.000Z');
  const later = expectNewOk(validateNewSchedule({
    start: '2026-12-18T09:00+08:00', end: '2026-12-18T10:00+08:00', now: NOW_MS,
  }));
  assert.equal(later.endIso, '2026-12-18T02:00:00.000Z');
});

// ---------------------------------------------------------------------------
// validateNewSchedule：失败路径（旧行为 + 严格 start + fireAt + 上限）
// ---------------------------------------------------------------------------

test('validateNewSchedule：start 缺失/空白为 TIME_MISSING（end 缺失不算错误）', () => {
  const missingInputs = [
    undefined,
    null,
    {},
    { now: NOW_MS },
    { start: undefined, now: NOW_MS },
    { start: null, now: NOW_MS },
    { start: '', now: NOW_MS },
    { start: '   ', now: NOW_MS },
    { start: null, end: '2026-12-18T10:00+08:00', reminders: [10], now: NOW_MS },
  ];
  for (const input of missingInputs) {
    expectError(validateNewSchedule(input), errorCode.TIME_MISSING);
  }
});

test('validateNewSchedule：start/end 不可解析、非法日期、斜杠格式、自然语言均为 TIME_INVALID（不滚日期）', () => {
  const invalidStarts = [
    '明天上午九点',
    'tomorrow 9am',
    '下周三下午三点',
    'not-a-date',
    '2027-02-30',
    '2027-02-30T09:00',
    '2027-02-30T09:00:00+08:00',
    '2026-02-30',
    '2026-02-29T10:00+08:00',
    '2027-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-12-00',
    '2026-04-31',
    '2026-12-18T25:00+08:00',
    '2026-12-18T09:60+08:00',
    '2026-12-18T09:00:60+08:00',
    '2026-12-18T24:00+08:00',
    '2026-12-18T09:00:00+24:00',
    '2026-12-18T09:00:00+08:60',
    '2026-12-18T09:00:00.1234567890+08:00',
    '2027/03/01 09:00',
    '2027-03-01 09:00:00/',
    '2026-12-18T09',
    '2026-12-18T09:00:00+08:00:00',
    '  ',
    12345,
    0,
    true,
    {},
    ['2026-12-18T09:00+08:00'],
    new Date(NOW_MS),
  ];
  for (const start of invalidStarts) {
    const result = validateNewSchedule({ start, now: NOW_MS });
    if (typeof start === 'string' && !start.trim()) expectError(result, errorCode.TIME_MISSING);
    else expectError(result, errorCode.TIME_INVALID);
  }
  for (const end of ['abc', '', '   ', '2026-02-30', '2027-02-30', '2027/03/01 09:00', 123, true, {}, '2026-12-18T09:00:00.1234567890+08:00']) {
    expectError(validateNewSchedule({ start: '2026-12-18T09:00+08:00', end, now: NOW_MS }), errorCode.TIME_INVALID);
  }
});

test('validateNewSchedule：start 必须严格晚于 now —— start<=now → TIME_IN_PAST；now 后 1ms 允许', () => {
  // 过去 / 相等（毫秒、秒、本地、显式偏移、纯日期）一律 TIME_IN_PAST。
  for (const start of [
    '2026-12-17T11:59:59+08:00',
    '2026-12-17T03:59:59.999Z',
    NOW_ISO,
    NOW_UTC_ISO,
    '2026-12-17T12:00:00',
    '2026-12-17T04:00:00Z',
    '2026-12-17',
  ]) {
    expectError(validateNewSchedule({ start, now: NOW_MS }), errorCode.TIME_IN_PAST);
  }
  // now 的三种表示下结论一致。
  for (const nowValue of [NOW_MS, NOW_ISO, new Date(NOW_MS)]) {
    expectError(validateNewSchedule({ start: NOW_ISO, now: nowValue }), errorCode.TIME_IN_PAST);
    expectError(validateNewSchedule({ start: '2026-12-17T11:59:59.999+08:00', now: nowValue }), errorCode.TIME_IN_PAST);
  }
  const plusOneMs = expectNewOk(validateNewSchedule({ start: '2026-12-17T04:00:00.001Z', now: NOW_MS }));
  assert.equal(plusOneMs.startMs, NOW_MS + 1);
  assert.equal(plusOneMs.startIso, '2026-12-17T04:00:00.001Z');
  expectNewOk(validateNewSchedule({ start: '2026-12-17T12:00:00.001+08:00', now: NOW_MS }));
  expectNewOk(validateNewSchedule({ start: '2026-12-17T12:00:01+08:00', now: NOW_MS }));
  // allowPast 只跳过 fireAt 检查，不放宽 start<=now。
  expectError(validateNewSchedule({ start: NOW_ISO, now: NOW_MS, allowPast: true }), errorCode.TIME_IN_PAST);
});

test('validateNewSchedule：now 支持毫秒/Date/ISO 与 0 值；巨大有限 now 归 NOW_INVALID 不抛 RangeError', () => {
  // now=0（1970-01-01T00:00:00Z）不能被当作缺省；相等也拒绝（严格未来）。
  expectError(validateNewSchedule({ start: '1969-12-31T23:59:59Z', now: 0 }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '1970-01-01T00:00:00Z', now: 0 }), errorCode.TIME_IN_PAST);
  const epoch = expectNewOk(validateNewSchedule({ start: '1970-01-01T00:00:00.001Z', now: 0 }));
  assert.equal(epoch.startMs, 1);
  expectError(validateNewSchedule({ start: '1970-01-01T00:00:00Z', now: 1 }), errorCode.TIME_IN_PAST);
  const epoch2 = expectNewOk(validateNewSchedule({ start: '1970-01-01T00:00:00.002Z', now: 1 }));
  assert.equal(epoch2.startMs, 2);
  // 无偏移 now 字符串按 timeZone 解释：12:00 上海 = 04:00Z。
  expectNewOk(validateNewSchedule({ start: '2026-12-17T12:00:00.001+08:00', now: '2026-12-17T12:00:00' }));
  expectError(validateNewSchedule({ start: NOW_ISO, now: '2026-12-17T12:00:00' }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: NOW_ISO, now: '2026-12-17T12:00:00.000+08:00' }), errorCode.TIME_IN_PAST);
  // 巨大有限 now（1e20 等）与非法 now → NOW_INVALID，不抛 RangeError。
  for (const now of ['not-a-date', '2027-02-30', '2027/03/01 09:00', NaN, Infinity, -Infinity, 1e20, -1e20, 8.64e15 + 1, -(8.64e15 + 1), {}, true, []]) {
    assert.doesNotThrow(() => validateNewSchedule({ start: '2026-12-18T09:00+08:00', now }));
    expectError(validateNewSchedule({ start: '2026-12-18T09:00+08:00', now }), errorCode.NOW_INVALID);
  }
  // 边界：now=8.64e15 可表示；start 小于它 → TIME_IN_PAST（不抛 RangeError）。
  expectError(validateNewSchedule({ start: '2026-12-18T09:00+08:00', now: 8.64e15 }), errorCode.TIME_IN_PAST);
});

test('validateNewSchedule：end 早于 start → END_BEFORE_START（跨时区按瞬时比较）', () => {
  expectError(validateNewSchedule({
    start: '2026-12-18T09:00:00+08:00', end: '2026-12-18T08:59:59+08:00', now: NOW_MS,
  }), errorCode.END_BEFORE_START);
  expectError(validateNewSchedule({
    start: '2026-12-18T09:00:00+08:00', end: '2026-12-18T00:30:00Z', now: NOW_MS,
  }), errorCode.END_BEFORE_START);
  expectError(validateNewSchedule({
    start: '2026-12-18T09:00:00+08:00', end: '2026-12-18T08:59:59.999+08:00', now: NOW_MS,
  }), errorCode.END_BEFORE_START);
  expectError(validateNewSchedule({
    start: '2026-12-18T09:00:00+08:00', end: '2026-12-17', now: NOW_MS,
  }), errorCode.END_BEFORE_START);
  // 同一瞬时但不同写法：允许。
  expectNewOk(validateNewSchedule({
    start: '2026-12-18T09:00:00+08:00', end: '2026-12-18T01:00:00Z', now: NOW_MS,
  }));
});

test('validateNewSchedule：全天 start 必须是 Asia/Shanghai 当地 00:00:00.000', () => {
  const valid = [
    '2026-12-18',
    '2026-12-18T00:00',
    '2026-12-18 00:00:00',
    '2026-12-18T00:00:00+08:00',
    '2026-12-17T16:00:00Z',
    '2026-12-17T16:00:00.000Z',
  ];
  for (const start of valid) {
    const result = expectNewOk(validateNewSchedule({ start, allDay: true, reminders: [0], now: NOW_MS }));
    assert.equal(result.allDay, true, start);
    assert.equal(result.startIso, '2026-12-17T16:00:00.000Z', start);
    assert.equal(result.startMs, Date.parse('2026-12-17T16:00:00Z'), start);
    assert.deepEqual(result.reminders, [0], start);
  }
  const invalid = [
    '2026-12-18T09:00:00+08:00',
    '2026-12-18T00:00:00.500+08:00',
    '2026-12-17T16:00:00.001Z',
    '2026-12-17T16:00:01Z',
    '2026-12-18T00:00:01+08:00',
    '2026-12-18T00:00:00+09:00',
    '2026-12-17T23:00:00Z',
    '2026-12-18T00:00:00-05:00',
  ];
  for (const start of invalid) {
    expectError(validateNewSchedule({ start, allDay: true, now: NOW_MS }), errorCode.ALL_DAY_TIME_INVALID);
  }
  // 同一非午夜 start 在非全天时是合法的。
  expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00:00+08:00', allDay: false, now: NOW_MS }));
});

test('validateNewSchedule：全天提醒 minutesBefore>0 拒绝，0 分钟允许', () => {
  const start = '2026-12-18';
  const base = { start, allDay: true, now: NOW_MS };
  assert.deepEqual(expectNewOk(validateNewSchedule({ ...base, reminders: [0] })).reminders, [0]);
  assert.deepEqual(expectNewOk(validateNewSchedule({ ...base, reminders: [] })).reminders, []);
  assert.deepEqual(expectNewOk(validateNewSchedule(base)).reminders, []);
  for (const reminders of [[30], [0, 30], [1440], [1]]) {
    expectError(validateNewSchedule({ ...base, reminders }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  }
  // 形状/重复/越界/条数错误先于全天语义。
  expectError(validateNewSchedule({ ...base, reminders: [0, 0, 10] }), errorCode.REMINDER_DUPLICATE);
  expectError(validateNewSchedule({ ...base, reminders: [-1] }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateNewSchedule({ ...base, reminders: [10081] }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateNewSchedule({ ...base, reminders: [1.5] }), errorCode.REMINDER_INVALID);
  expectError(validateNewSchedule({ ...base, reminders: [0, 1, 2, 3, 4, 5] }), errorCode.REMINDER_TOO_MANY);
  // 对照：普通定时事件 30 分钟提醒合法（fireAt 08:30+08 = 00:30Z 12-18 > now）。
  expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00+08:00', allDay: false, reminders: [30], now: NOW_MS }));
});

test('validateNewSchedule：普通事件允许多提醒（升序）、上限 5 条、范围 0–10080（与 reminders.js 一致）', () => {
  // 5 条（含 10080 边界）：远未来 start → 所有 fireAt > now。
  const five = expectNewOk(validateNewSchedule({
    start: FAR_START,
    end: '2027-01-10T10:00:00+08:00',
    allDay: false,
    reminders: [10080, 1440, 60, 30, 15],
    now: NOW_MS,
  }));
  assert.equal(five.startIso, FAR_START_ISO);
  assert.equal(five.endIso, '2027-01-10T02:00:00.000Z');
  assert.deepEqual(five.reminders, [15, 30, 60, 1440, 10080]);
  const sixInFive = expectNewOk(validateNewSchedule({
    start: FAR_START, reminders: [120, 60, 15, 5, 0], now: NOW_MS,
  }));
  assert.deepEqual(sixInFive.reminders, [0, 5, 15, 60, 120]);
  // 边界值合法：10080 分钟 = 7 天；0 = 准点。
  const maxMin = expectNewOk(validateNewSchedule({ start: FAR_START, reminders: [10080], now: NOW_MS }));
  assert.deepEqual(maxMin.reminders, [10080]);
  // 6 条 → REMINDER_TOO_MANY（原始长度优先）；超范围 → REMINDER_OUT_OF_RANGE。
  expectError(validateNewSchedule({ start: FAR_START, reminders: [0, 1, 2, 3, 4, 5], now: NOW_MS }), errorCode.REMINDER_TOO_MANY);
  expectError(validateNewSchedule({ start: FAR_START, reminders: [10, 10, 10, 10, 10, 10], now: NOW_MS }), errorCode.REMINDER_TOO_MANY);
  expectError(validateNewSchedule({ start: FAR_START, reminders: [10081], now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateNewSchedule({ start: FAR_START, reminders: [-1], now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
  // 边界值 10081 在近 start 下也先报越界（先于 fireAt 检查）。
  expectError(validateNewSchedule({ start: '2026-12-18T09:00+08:00', reminders: [10081], now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
});

test('validateNewSchedule：重复/越界/非整数/非法类型提醒的精确错误码', () => {
  const base = { start: FAR_START, now: NOW_MS };
  for (const reminders of [[10, 10], [10, 5, 10], [0, 0], [5, 15, 5]]) {
    expectError(validateNewSchedule({ ...base, reminders }), errorCode.REMINDER_DUPLICATE);
  }
  for (const reminders of [[-1], [-5, 10], [10081], [10, 10081], [10081, 10081], [0, 10080, 10081]]) {
    expectError(validateNewSchedule({ ...base, reminders }), errorCode.REMINDER_OUT_OF_RANGE);
  }
  const invalid = [
    [1.5], [10, 2.5], ['10'], [null], [undefined], [NaN], [Infinity], [-Infinity],
    [Number.MAX_SAFE_INTEGER + 1], [true], [{}], [{ minutesBefore: 10 }], [{ minutes: 10 }],
    '10', 10, { 0: 10 }, true,
  ];
  for (const reminders of invalid) {
    expectError(validateNewSchedule({ ...base, reminders }), errorCode.REMINDER_INVALID);
  }
  // 5 条内：重复优先于后续项的越界（按原顺序逐项判断）；5 条内越界正常报 OUT_OF_RANGE。
  expectError(validateNewSchedule({ ...base, reminders: [0, 0, 1, 2, 3] }), errorCode.REMINDER_DUPLICATE);
  expectError(validateNewSchedule({ ...base, reminders: [0, 1, 2, 3, 10081] }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateNewSchedule({ ...base, reminders: [0, 1, 2, 3, 4, -1] }), errorCode.REMINDER_TOO_MANY);
  expectNewOk(validateNewSchedule({ ...base, reminders: [0, 1, 2, 3, 4] }));
});

test('validateNewSchedule：allDay 非布尔值拒绝；省略/null 视为 false', () => {
  for (const allDay of ['true', 'false', 1, 0, {}, []]) {
    expectError(validateNewSchedule({ start: '2026-12-18T09:00+08:00', allDay, now: NOW_MS }), errorCode.ALL_DAY_INVALID);
  }
  const omitted = expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00+08:00', now: NOW_MS }));
  assert.equal(omitted.allDay, false);
  const nulled = expectNewOk(validateNewSchedule({
    start: '2026-12-18T09:00+08:00', allDay: null, reminders: [60], now: NOW_MS,
  }));
  assert.equal(nulled.allDay, false);
  assert.deepEqual(nulled.reminders, [60]);
});

test('validateNewSchedule：timeZone 参数生效（默认 Asia/Shanghai），非法时区拒绝，DST 跳变不存在时间拒绝', () => {
  // 默认与显式 Asia/Shanghai 等价。
  const def = expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00', now: NOW_MS }));
  const explicit = expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00', now: NOW_MS, timeZone: 'Asia/Shanghai' }));
  assert.equal(def.startIso, explicit.startIso);
  assert.equal(def.startIso, '2026-12-18T01:00:00.000Z');

  // UTC：同一字符串 09:00 即 09:00Z；当地 00:00 是 00:00Z。
  assert.equal(expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00', now: NOW_MS, timeZone: 'UTC' })).startIso, '2026-12-18T09:00:00.000Z');
  assert.equal(expectNewOk(validateNewSchedule({ start: '2026-12-18', now: NOW_MS, timeZone: 'UTC' })).startIso, '2026-12-18T00:00:00.000Z');
  assert.equal(expectNewOk(validateNewSchedule({ start: '2026-12-18T00:00:00Z', allDay: true, now: NOW_MS, timeZone: 'UTC' })).startIso, '2026-12-18T00:00:00.000Z');
  // 默认时区下 00:00Z 是上海 08:00，不是全天整点；UTC 下上海午夜 16:00Z 不是 UTC 整点。
  expectError(validateNewSchedule({ start: '2026-12-18T00:00:00Z', allDay: true, now: NOW_MS }), errorCode.ALL_DAY_TIME_INVALID);
  expectError(validateNewSchedule({ start: '2026-12-17T16:00:00Z', allDay: true, now: NOW_MS, timeZone: 'UTC' }), errorCode.ALL_DAY_TIME_INVALID);

  // America/New_York：2026-12-18 为 EST（UTC-5）。
  assert.equal(expectNewOk(validateNewSchedule({ start: '2026-12-18T09:00', now: NOW_MS, timeZone: 'America/New_York' })).startIso, '2026-12-18T14:00:00.000Z');
  assert.equal(expectNewOk(validateNewSchedule({ start: '2026-12-18', now: NOW_MS, timeZone: 'America/New_York' })).startIso, '2026-12-18T05:00:00.000Z');
  expectNewOk(validateNewSchedule({ start: '2026-12-18T05:00:00Z', allDay: true, now: NOW_MS, timeZone: 'America/New_York' }));
  expectError(validateNewSchedule({ start: '2026-12-18T00:00:00Z', allDay: true, now: NOW_MS, timeZone: 'America/New_York' }), errorCode.ALL_DAY_TIME_INVALID);
  // 无偏移 now 也按 timeZone：NY 2026-12-17T12:00 = 17:00Z。
  // 若误按 UTC 理解 now（12:00Z），start 12:00Z 会被误判为相等/未来；按 NY 解释则已过去 5 小时 → TIME_IN_PAST。
  expectError(validateNewSchedule({
    start: '2026-12-17T12:00:00Z', now: '2026-12-17T12:00:00', timeZone: 'America/New_York',
  }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({
    start: '2026-12-17T16:59:59Z', now: '2026-12-17T12:00:00', timeZone: 'America/New_York',
  }), errorCode.TIME_IN_PAST);
  // start 17:00Z 与 now 相等 → 严格未来规则下仍拒绝；17:00:01Z 才允许。
  expectError(validateNewSchedule({
    start: '2026-12-17T17:00:00Z', now: '2026-12-17T12:00:00', timeZone: 'America/New_York',
  }), errorCode.TIME_IN_PAST);
  expectNewOk(validateNewSchedule({
    start: '2026-12-17T17:00:01Z', now: '2026-12-17T12:00:00', timeZone: 'America/New_York',
  }));
  // 夏令时跳变导致不存在的本地时间：显式拒绝（不静默滚动到 03:30）。
  expectError(validateNewSchedule({
    start: '2026-03-08T02:30', now: '2026-03-01T00:00:00Z', timeZone: 'America/New_York',
  }), errorCode.TIME_INVALID);

  for (const timeZone of ['Mars/Olympus', 'Not/AZone', 123, {}, true]) {
    expectError(validateNewSchedule({ start: '2026-12-18T09:00+08:00', now: NOW_MS, timeZone }), errorCode.TIMEZONE_INVALID);
  }
});

test('validateNewSchedule：冻结入参可校验，不产生任何写入', () => {
  const input = Object.freeze({
    start: '2026-12-18T09:00:00+08:00',
    end: '2026-12-18T10:00:00+08:00',
    reminders: Object.freeze([15, 5]),
    now: NOW_MS,
  });
  const result = expectNewOk(validateNewSchedule(input));
  assert.deepEqual(result.reminders, [5, 15]);
  assert.deepEqual(input.reminders, [15, 5]);
});

// ---------------------------------------------------------------------------
// validateNewSchedule：提醒触发时刻（B1）
// ---------------------------------------------------------------------------

test('create fireAt：start 未来但提醒触发已过去/恰为 now → REMINDER_FIRE_TIME_PAST（Lead 例：now=04:00Z, start=12:10+08, reminders[60]）', () => {
  const nowMs = Date.parse('2026-12-17T04:00:00Z');
  const start = '2026-12-17T12:10:00+08:00'; // = 04:10Z，比 now 晚 10 分钟
  // Lead 指定案例：提前 60 分钟 → fireAt 03:10Z <= now 04:00Z → 拒绝。
  const rejected = expectError(validateNewSchedule({ start, reminders: [60], now: nowMs }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.ok(rejected.message.includes('60'), 'message 应含分钟数');
  assert.ok(rejected.message.includes('2026-12-17T03:10:00.000Z'), 'message 应含 fireAt ISO');
  assert.ok(rejected.message.includes('2026-12-17T04:00:00.000Z'), 'message 应含 now ISO');
  // fireAt === now 也拒绝（严格 > now）。
  expectError(validateNewSchedule({ start, reminders: [10], now: nowMs }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateNewSchedule({ start, reminders: [11], now: nowMs }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateNewSchedule({ start, reminders: [60, 120], now: nowMs }), errorCode.REMINDER_FIRE_TIME_PAST);
  // 未来 fireAt 允许：提前 9 分钟 → 04:01Z；0 分钟 → 04:10Z。
  const ok9 = expectNewOk(validateNewSchedule({ start, reminders: [9], now: nowMs }));
  assert.equal(ok9.startIso, '2026-12-17T04:10:00.000Z');
  assert.equal(ok9.startIso, '2026-12-17T04:10:00.000Z');
  assert.equal(ok9.startMs, Date.parse(start));
  assert.deepEqual(ok9.reminders, [9]);
  assert.deepEqual(expectNewOk(validateNewSchedule({ start, reminders: [9, 0], now: nowMs })).reminders, [0, 9]);
  const okMix = expectNewOk(validateNewSchedule({ start, reminders: [0, 1, 5, 9], now: nowMs }));
  assert.deepEqual(okMix.reminders, [0, 1, 5, 9]);
  // 多条中部分过点：拒绝并报告最早过点的那条。
  const partial = expectError(validateNewSchedule({ start, reminders: [0, 60], now: nowMs }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.ok(partial.message.includes('2026-12-17T03:10:00.000Z'));
  assert.ok(!partial.message.includes('共'), '仅 1 条过点时不写共 N 条');
  const twoMissed = expectError(validateNewSchedule({ start, reminders: [60, 120], now: nowMs }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.ok(twoMissed.message.includes('120'), '最早过点的是提前 120 分钟（02:10Z）');
  assert.ok(twoMissed.message.includes('2026-12-17T02:10:00.000Z'));
  assert.ok(twoMissed.message.includes('共 2 条'));
  // 顺序：start 过去先报 TIME_IN_PAST；形状错误先于 fireAt。
  expectError(validateNewSchedule({ start: NOW_ISO, reminders: [60], now: nowMs }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start, reminders: [-1], now: nowMs }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateNewSchedule({ start, reminders: [10, 10], now: nowMs }), errorCode.REMINDER_DUPLICATE);
});

test('create fireAt：无提醒 / reminder 0 与 now 边界（start 必须严格未来；0 分钟 fireAt=start）', () => {
  const startAtPlus1ms = '2026-12-17T04:00:00.001Z';
  // 无提醒：只看 start 严格未来。
  expectNewOk(validateNewSchedule({ start: startAtPlus1ms, now: NOW_MS }));
  expectNewOk(validateNewSchedule({ start: startAtPlus1ms, reminders: [], now: NOW_MS }));
  expectError(validateNewSchedule({ start: NOW_UTC_ISO, reminders: [], now: NOW_MS }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: NOW_UTC_ISO, now: NOW_MS }), errorCode.TIME_IN_PAST);
  // reminder 0：fireAt = startMs。start = now+1ms → 允许；start = now → 先 TIME_IN_PAST。
  const zero = expectNewOk(validateNewSchedule({ start: startAtPlus1ms, reminders: [0], now: NOW_MS }));
  assert.deepEqual(zero.reminders, [0]);
  assert.equal(zero.startMs, NOW_MS + 1);
  expectError(validateNewSchedule({ start: NOW_UTC_ISO, reminders: [0], now: NOW_MS }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: NOW_ISO, reminders: [0], now: NOW_MS }), errorCode.TIME_IN_PAST);
  // start=now+1ms 但提前 1 分钟 → fireAt = 03:59:00.001Z <= now → REMINDER_FIRE_TIME_PAST。
  expectError(validateNewSchedule({ start: startAtPlus1ms, reminders: [1], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateNewSchedule({ start: startAtPlus1ms, reminders: [0, 1], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  // start=now+10min：0 分钟允许（fireAt=start>now）；1..9 分钟允许；10 分钟 fireAt===now 拒绝。
  const tenLater = '2026-12-17T04:10:00.000Z';
  expectNewOk(validateNewSchedule({ start: tenLater, reminders: [0, 1, 9], now: NOW_MS }));
  expectError(validateNewSchedule({ start: tenLater, reminders: [10], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateNewSchedule({ start: tenLater, reminders: [0, 10], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
});

test('create fireAt：全天 0 分钟与 now 边界（allDay 当地 00:00 + start 严格未来 + fireAt=start>now）', () => {
  const midnight = Date.parse('2026-12-17T16:00:00Z'); // 上海 2026-12-18 00:00:00
  // allDay [0]：start = 当地 00:00；now = start 前 1ms → 允许（fireAt=start>now）。
  const ok = expectNewOk(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: midnight - 1 }));
  assert.equal(ok.startMs, midnight);
  assert.equal(ok.startIso, '2026-12-17T16:00:00.000Z');
  assert.equal(ok.allDay, true);
  assert.deepEqual(ok.reminders, [0]);
  // now === start → TIME_IN_PAST（严格未来；无提醒 / 有 [0] 一样）。
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: midnight }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, now: midnight }), errorCode.TIME_IN_PAST);
  // 次日全天 [0] 在 now=当日 00:00 时合法：fireAt=次日 00:00 > now。
  const next = expectNewOk(validateNewSchedule({ start: '2026-12-19', allDay: true, reminders: [0], now: midnight }));
  assert.equal(next.startIso, '2026-12-18T16:00:00.000Z');
  // 00:00 之后 1 秒：当日全天已过去；次日全天仍可。
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: midnight + 1000 }), errorCode.TIME_IN_PAST);
  expectNewOk(validateNewSchedule({ start: '2026-12-19', allDay: true, reminders: [0], now: midnight + 1000 }));
  // allDay+[0] 在 NOW_MS（12-17 12:00+08）下：12-18 00:00+08 = 16:00Z > 04:00Z → 允许。
  const day = expectNewOk(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: NOW_MS }));
  assert.deepEqual(day.reminders, [0]);
  // allDay + >0 先报全天语义（早于 fireAt）。
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [1], now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0, 30], now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
});

test('validateNewSchedule：allowPast / allowPastFireTimes 仅跳过 fireAt 检查（start<=now 仍拒绝）', () => {
  const start = '2026-12-17T12:10:00+08:00';
  expectError(validateNewSchedule({ start, reminders: [60], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  const allowed = expectNewOk(validateNewSchedule({ start, reminders: [60], now: NOW_MS, allowPast: true }));
  assert.deepEqual(allowed.reminders, [60]);
  assert.deepEqual(expectNewOk(validateNewSchedule({ start, reminders: [60], now: NOW_MS, allowPastFireTimes: true })).reminders, [60]);
  // fireAt===now 也可被 allowPast 放行。
  expectNewOk(validateNewSchedule({ start, reminders: [10], now: NOW_MS, allowPast: true }));
  // 但 start<=now 不放宽。
  expectError(validateNewSchedule({ start: NOW_ISO, now: NOW_MS, allowPast: true }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: NOW_ISO, reminders: [60], now: NOW_MS, allowPast: true }), errorCode.TIME_IN_PAST);
  // 仅 true 才跳过（truthy 字符串不算）。
  expectError(validateNewSchedule({ start, reminders: [60], now: NOW_MS, allowPast: 'yes' }), errorCode.REMINDER_FIRE_TIME_PAST);
});

// ---------------------------------------------------------------------------
// validateReminderOffsets：纯助手
// ---------------------------------------------------------------------------

test('validateReminderOffsets：成功返回 {ok,reminders} 升序新数组，allDay 缺省为 false；上限与 reminders.js 一致', () => {
  const input = [30, 5, 0, 60];
  const result = expectReminderOk(validateReminderOffsets({ reminders: input }));
  assert.deepEqual(result.reminders, [0, 5, 30, 60]);
  assert.notEqual(result.reminders, input);
  assert.deepEqual(input, [30, 5, 0, 60]);
  assert.deepEqual(expectReminderOk(validateReminderOffsets({ allDay: false, reminders: input })).reminders, [0, 5, 30, 60]);
  assert.deepEqual(expectReminderOk(validateReminderOffsets({ allDay: true, reminders: [0] })).reminders, [0]);
  assert.deepEqual(expectReminderOk(validateReminderOffsets({})).reminders, []);
  assert.deepEqual(expectReminderOk(validateReminderOffsets({ reminders: undefined })).reminders, []);
  assert.deepEqual(expectReminderOk(validateReminderOffsets({ reminders: null })).reminders, []);
  assert.deepEqual(expectReminderOk(validateReminderOffsets()).reminders, []);
  // 边界与条数：5 条合法；10080 合法；0 合法。
  assert.deepEqual(expectReminderOk(validateReminderOffsets({ reminders: [0, 15, 60, 1440, 10080] })).reminders, [0, 15, 60, 1440, 10080]);
  assert.deepEqual(expectReminderOk(validateReminderOffsets({ reminders: [10080] })).reminders, [10080]);
  assert.deepEqual(expectReminderOk(validateReminderOffsets({ reminders: [10080, 0] })).reminders, [0, 10080]);
});

test('validateReminderOffsets：条数/范围/重复/类型/全天语义的精确错误码与优先级', () => {
  // 条数：原始 length>5 最优先（先于重复/越界/类型）。
  for (const reminders of [[0, 1, 2, 3, 4, 5], [10, 10, 10, 10, 10, 10], [10081, 10082, 10083, 10084, 10085, 10086], [0, 0, 1, 2, 3, 4], [1.5, 0, 1, 2, 3, 4]]) {
    expectError(validateReminderOffsets({ allDay: false, reminders }), errorCode.REMINDER_TOO_MANY);
  }
  // 范围：整数 <0 或 >10080（0 与 10080 为合法边界）。
  for (const reminders of [[-1], [-5, 10], [10081], [10, 10081], [10081, 10081], [0, 10080, 10081]]) {
    expectError(validateReminderOffsets({ allDay: false, reminders }), errorCode.REMINDER_OUT_OF_RANGE);
  }
  // 重复（5 条内）。
  for (const reminders of [[10, 10], [10, 5, 10], [0, 0], [5, 15, 5], [0, 0, 1, 2, 3]]) {
    expectError(validateReminderOffsets({ allDay: false, reminders }), errorCode.REMINDER_DUPLICATE);
  }
  // 类型：非 number / 非安全整数 → REMINDER_INVALID。
  for (const reminders of [
    [1.5], [10, 2.5], ['10'], [null], [undefined], [NaN], [Infinity], [-Infinity],
    [Number.MAX_SAFE_INTEGER + 1], [true], [{}], [{ minutesBefore: 10 }], [{ minutes: 10 }],
    '10', 10, { 0: 10 }, true,
  ]) {
    expectError(validateReminderOffsets({ allDay: false, reminders }), errorCode.REMINDER_INVALID);
  }
  // 全天语义：>0 → ALL_DAY_REMINDER_BEFORE_DAY_START；形状/重复错误先于全天语义。
  expectError(validateReminderOffsets({ allDay: true, reminders: [5] }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectError(validateReminderOffsets({ allDay: true, reminders: [0, 5] }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectError(validateReminderOffsets({ allDay: true, reminders: [10080] }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectError(validateReminderOffsets({ allDay: true, reminders: [0, 0, 5] }), errorCode.REMINDER_DUPLICATE);
  expectError(validateReminderOffsets({ allDay: true, reminders: [10, 10] }), errorCode.REMINDER_DUPLICATE);
  expectError(validateReminderOffsets({ allDay: true, reminders: [1.5] }), errorCode.REMINDER_INVALID);
  expectError(validateReminderOffsets({ allDay: true, reminders: [-1] }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateReminderOffsets({ allDay: true, reminders: [10081] }), errorCode.REMINDER_OUT_OF_RANGE);
  for (const allDay of ['yes', 1, 0, {}]) {
    expectError(validateReminderOffsets({ allDay, reminders: [10] }), errorCode.ALL_DAY_INVALID);
  }
});

// ---------------------------------------------------------------------------
// validateReminderFireTimes / reminderFireAtMs 助手
// ---------------------------------------------------------------------------

test('validateReminderFireTimes：成功返回 fireAts（按 minutesBefore 升序、fireAt=startMs-分钟*60000）；startMs/start/Date/timeZone 均可', () => {
  const startMs = Date.parse('2026-12-17T04:10:00Z');
  const basic = expectFireOk(validateReminderFireTimes({ startMs, reminders: [9, 0], now: NOW_MS }));
  assert.deepEqual(basic.fireAts, [
    { minutesBefore: 0, fireAt: startMs, fireAtIso: '2026-12-17T04:10:00.000Z' },
    { minutesBefore: 9, fireAt: Date.parse('2026-12-17T04:01:00Z'), fireAtIso: '2026-12-17T04:01:00.000Z' },
  ]);
  // start 字符串（带偏移 / 无偏移 + timeZone）与 Date 形式等价。
  assert.deepEqual(expectFireOk(validateReminderFireTimes({ start: '2026-12-17T12:10:00+08:00', reminders: [9, 0], now: NOW_ISO })).fireAts, basic.fireAts);
  assert.deepEqual(expectFireOk(validateReminderFireTimes({ startMs: new Date(startMs), reminders: [9, 0], now: new Date(NOW_MS) })).fireAts, basic.fireAts);
  assert.deepEqual(expectFireOk(validateReminderFireTimes({ start: '2026-12-17T04:10:00', reminders: [9, 0], now: NOW_MS, timeZone: 'UTC' })).fireAts, basic.fireAts);
  // 无提醒 / reminders 省略 → fireAts:[]（不检查 start 是否过去）。
  assert.deepEqual(expectFireOk(validateReminderFireTimes({ startMs, reminders: [], now: NOW_MS })).fireAts, []);
  assert.deepEqual(expectFireOk(validateReminderFireTimes({ startMs, now: NOW_MS })).fireAts, []);
  assert.deepEqual(expectFireOk(validateReminderFireTimes({ startMs: Date.parse('2026-12-16T00:00:00Z'), reminders: [], now: NOW_MS })).fireAts, []);
  // 全天 0 分钟：fireAt=start。
  const day = expectFireOk(validateReminderFireTimes({ start: '2026-12-18', reminders: [0], now: NOW_MS, allDay: true }));
  assert.deepEqual(day.fireAts, [{ minutesBefore: 0, fireAt: Date.parse('2026-12-17T16:00:00Z'), fireAtIso: '2026-12-17T16:00:00.000Z' }]);
  // now 省略 → Date.now()：未来 fireAt 允许，过去 fireAt 拒绝。
  const futureStart = Date.now() + 3600e3;
  const auto = expectFireOk(validateReminderFireTimes({ startMs: futureStart, reminders: [30] }));
  assert.equal(auto.fireAts[0].fireAt, futureStart - 30 * 60000);
  expectError(validateReminderFireTimes({ startMs: Date.now() - 3600e3, reminders: [30] }), errorCode.REMINDER_FIRE_TIME_PAST);
});

test('validateReminderFireTimes：fireAt<=now → REMINDER_FIRE_TIME_PAST；allowPast 仅跳过该判断；形状/全天/入参错误同码', () => {
  const startMs = Date.parse('2026-12-17T04:10:00Z');
  const rejected = expectError(validateReminderFireTimes({ startMs, reminders: [60], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.ok(rejected.message.includes('60'));
  assert.ok(rejected.message.includes('2026-12-17T03:10:00.000Z'));
  assert.ok(rejected.message.includes('2026-12-17T04:00:00.000Z'));
  // 严格边界：10 分钟 → fireAt===now 拒绝；11 分钟 → 03:59Z 拒绝；9 分钟 → 04:01Z 允许。
  expectError(validateReminderFireTimes({ startMs, reminders: [10], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateReminderFireTimes({ startMs, reminders: [11], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectFireOk(validateReminderFireTimes({ startMs, reminders: [9], now: NOW_MS }));
  // 过去 start + 0 分钟：fireAt=start 过去 → 拒绝。
  expectError(validateReminderFireTimes({ startMs: Date.parse('2026-12-16T00:00:00Z'), reminders: [0], now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  // allowPast：仍返回 fireAts（过点也返回），只跳过拒绝。
  const allowed = expectFireOk(validateReminderFireTimes({ startMs, reminders: [60], now: NOW_MS, allowPast: true }));
  assert.deepEqual(allowed.fireAts, [{ minutesBefore: 60, fireAt: Date.parse('2026-12-17T03:10:00Z'), fireAtIso: '2026-12-17T03:10:00.000Z' }]);
  expectFireOk(validateReminderFireTimes({ startMs, reminders: [10], now: NOW_MS, allowPastFireTimes: true }));
  // allowPast 不绕过形状/范围/重复/全天语义。
  expectError(validateReminderFireTimes({ startMs, reminders: [-1], now: NOW_MS, allowPast: true }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateReminderFireTimes({ startMs, reminders: [0, 1, 2, 3, 4, 5], now: NOW_MS, allowPast: true }), errorCode.REMINDER_TOO_MANY);
  expectError(validateReminderFireTimes({ startMs, reminders: [10, 10], now: NOW_MS, allowPast: true }), errorCode.REMINDER_DUPLICATE);
  expectError(validateReminderFireTimes({ startMs, reminders: [1.5], now: NOW_MS, allowPast: true }), errorCode.REMINDER_INVALID);
  expectError(validateReminderFireTimes({ startMs, reminders: [5], now: NOW_MS, allDay: true }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectError(validateReminderFireTimes({ startMs, reminders: [5], now: NOW_MS, allDay: 'yes' }), errorCode.ALL_DAY_INVALID);
  expectError(validateReminderFireTimes({ startMs, reminders: '10', now: NOW_MS }), errorCode.REMINDER_INVALID);
  expectError(validateReminderFireTimes({ startMs, reminders: [10081], now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
  // 入参错误。
  expectError(validateReminderFireTimes({ reminders: [5], now: NOW_MS }), errorCode.TIME_MISSING);
  expectError(validateReminderFireTimes({ start: '明天九点', reminders: [5], now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateReminderFireTimes({ start: '2027-02-30', reminders: [5], now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateReminderFireTimes({ startMs: 1e20, reminders: [5], now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateReminderFireTimes({ startMs, reminders: [5], now: 1e20 }), errorCode.NOW_INVALID);
  expectError(validateReminderFireTimes({ startMs, reminders: [5], now: NOW_MS, timeZone: 'Mars/Olympus' }), errorCode.TIMEZONE_INVALID);
});

// ---------------------------------------------------------------------------
// validateSchedulePatch：只改非时间字段 / 过期事件
// ---------------------------------------------------------------------------

test('validateSchedulePatch：只改 title/location/repeat/end 的过期事件允许（不重验旧 start、不触发 fireAt）', () => {
  const title = expectPatchOk(validateSchedulePatch({ patch: { title: '新标题' }, existing: PAST_EVENT, now: NOW_MS }));
  assert.deepEqual(title.patch, { title: '新标题' });
  assert.equal('start' in title.patch, false);
  assert.equal('end' in title.patch, false);
  assert.equal('allDay' in title.patch, false);
  assert.equal('reminders' in title.patch, false);
  assert.equal(title.startIso, PAST_EVENT.start);
  assert.equal(title.startMs, Date.parse(PAST_EVENT.start));
  assert.equal(title.endIso, PAST_EVENT.end);
  assert.equal(title.allDay, false);
  assert.deepEqual(title.reminders, [15]);

  const loc = expectPatchOk(validateSchedulePatch({ patch: { location: '会议室 A' }, existing: PAST_EVENT, now: NOW_MS }));
  assert.deepEqual(loc.patch, { location: '会议室 A' });
  assert.equal(loc.startIso, PAST_EVENT.start);

  const both = expectPatchOk(validateSchedulePatch({
    patch: { title: '周会（改）', location: '线上', repeat: 'FREQ=WEEKLY' },
    existing: PAST_EVENT, now: NOW_MS,
  }));
  assert.deepEqual(both.patch, { title: '周会（改）', location: '线上', repeat: 'FREQ=WEEKLY' });
  assert.equal(both.startIso, PAST_EVENT.start);
  assert.equal(both.endIso, PAST_EVENT.end);
  assert.deepEqual(both.reminders, [15]);

  // 只改 end（不触及 start/reminders/allDay）：过期事件也允许；end 可落在过去，只要 >= 最终 start。
  const pastEnd = expectPatchOk(validateSchedulePatch({ patch: { end: '2026-12-16T01:30:00Z' }, existing: PAST_EVENT, now: NOW_MS }));
  assert.equal(pastEnd.endIso, '2026-12-16T01:30:00.000Z');
  assert.equal(pastEnd.startIso, PAST_EVENT.start);
  const clearedEnd = expectPatchOk(validateSchedulePatch({ patch: { end: null }, existing: PAST_EVENT, now: NOW_MS }));
  assert.equal(clearedEnd.endIso, null);
  assert.equal(clearedEnd.patch.end, null);
  assert.equal(clearedEnd.startIso, PAST_EVENT.start);
  expectError(validateSchedulePatch({ patch: { end: '2026-12-16T00:59:59Z' }, existing: PAST_EVENT, now: NOW_MS }), errorCode.END_BEFORE_START);

  // 未来事件只改 title：最终状态不变。
  const future = expectPatchOk(validateSchedulePatch({ patch: { title: 'x' }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.equal(future.startIso, FUTURE_EVENT.start);
  assert.equal(future.endIso, FUTURE_EVENT.end);
  assert.deepEqual(future.reminders, [10, 60]);
});

test('validateSchedulePatch：过期事件改 reminders —— 最终态 fireAt<=now → REMINDER_FIRE_TIME_PAST；清空 [] 允许', () => {
  // 过期定时事件：任何提醒的 fireAt 都 <= now → 拒绝。
  for (const reminders of [[30, 5], [0], [15], [1]]) {
    expectError(validateSchedulePatch({ patch: { reminders }, existing: PAST_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  }
  // 清空提醒（[] / null）→ 最终无 fireAt → 允许。
  const cleared = expectPatchOk(validateSchedulePatch({ patch: { reminders: [] }, existing: PAST_EVENT, now: NOW_MS }));
  assert.deepEqual(cleared.patch, { reminders: [] });
  assert.deepEqual(cleared.reminders, []);
  assert.equal(cleared.startIso, PAST_EVENT.start);
  assert.equal(cleared.endIso, PAST_EVENT.end);
  const clearedNull = expectPatchOk(validateSchedulePatch({ patch: { reminders: null }, existing: PAST_EVENT, now: NOW_MS }));
  assert.deepEqual(clearedNull.patch, { reminders: [] });
  assert.deepEqual(clearedNull.reminders, []);
  // 过期全天事件 + [0]：fireAt=start 已过去 → 拒绝；全天语义（>0）先于 fireAt。
  expectError(validateSchedulePatch({ patch: { reminders: [0] }, existing: ALL_DAY_PAST_ZERO, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateSchedulePatch({ patch: { reminders: [10] }, existing: ALL_DAY_PAST_ZERO, now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  const dayCleared = expectPatchOk(validateSchedulePatch({ patch: { reminders: [] }, existing: ALL_DAY_PAST_ZERO, now: NOW_MS }));
  assert.deepEqual(dayCleared.reminders, []);
  assert.equal(dayCleared.allDay, true);
  // 形状错误优先。
  expectError(validateSchedulePatch({ patch: { reminders: [10, 10] }, existing: PAST_EVENT, now: NOW_MS }), errorCode.REMINDER_DUPLICATE);
  expectError(validateSchedulePatch({ patch: { reminders: [-1] }, existing: PAST_EVENT, now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateSchedulePatch({ patch: { reminders: [10081] }, existing: PAST_EVENT, now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateSchedulePatch({ patch: { reminders: [1.5] }, existing: PAST_EVENT, now: NOW_MS }), errorCode.REMINDER_INVALID);
  expectError(validateSchedulePatch({ patch: { reminders: '10' }, existing: PAST_EVENT, now: NOW_MS }), errorCode.REMINDER_INVALID);
  expectError(validateSchedulePatch({ patch: { reminders: [0, 1, 2, 3, 4, 5] }, existing: PAST_EVENT, now: NOW_MS }), errorCode.REMINDER_TOO_MANY);
});

// ---------------------------------------------------------------------------
// validateSchedulePatch：start / end / reminders / allDay 最终态
// ---------------------------------------------------------------------------

test('validateSchedulePatch：含 start 且新 start<=now → TIME_IN_PAST；start>now 允许；过期事件可改到未来', () => {
  // 过去 / 相等（严格未来）。
  expectError(validateSchedulePatch({ patch: { start: '2026-12-17T01:00:00Z' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_IN_PAST);
  expectError(validateSchedulePatch({ patch: { start: NOW_ISO }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_IN_PAST);
  expectError(validateSchedulePatch({ patch: { start: NOW_UTC_ISO }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_IN_PAST);
  expectError(validateSchedulePatch({ patch: { start: '2026-12-17T12:00:00' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_IN_PAST);
  // 即使新 start 与已过期事件的旧 start 相同，只要 patch 显式带 start 仍拒绝。
  expectError(validateSchedulePatch({ patch: { start: PAST_EVENT.start }, existing: PAST_EVENT, now: NOW_MS }), errorCode.TIME_IN_PAST);
  expectError(validateSchedulePatch({ patch: { title: 't', start: '2026-12-16T09:00+08:00' }, existing: PAST_EVENT, now: NOW_MS }), errorCode.TIME_IN_PAST);

  // start = now+1s 允许（无提醒事件，避免 fireAt 干扰）；旧 end 仍晚于新 start。
  const noRem = { ...FUTURE_EVENT, reminders: [] };
  const near = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-17T12:00:01+08:00' }, existing: noRem, now: NOW_MS }));
  assert.equal(near.startIso, '2026-12-17T04:00:01.000Z');
  assert.equal(near.startMs, NOW_MS + 1000);
  assert.equal(near.patch.start, '2026-12-17T04:00:01.000Z');
  assert.equal(near.patch.startMs, NOW_MS + 1000);
  assert.equal(near.endIso, FUTURE_EVENT.end);

  // 过期事件改到未来：旧 end 为空且无提醒 → 允许。
  const moved = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-18T09:00+08:00' }, existing: PAST_NO_REMINDERS, now: NOW_MS }));
  assert.equal(moved.startIso, '2026-12-18T01:00:00.000Z');
  assert.equal(moved.endIso, null);
  assert.equal(moved.patch.start, '2026-12-18T01:00:00.000Z');
  // 过期事件带旧提醒 [15] 改到未来：旧 end 为空，新 fireAt=00:45Z 12-18 > now → 允许。
  const pastWithReminder = { ...PAST_EVENT, end: null };
  const movedRem = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-18T09:00+08:00' }, existing: pastWithReminder, now: NOW_MS }));
  assert.equal(movedRem.startIso, '2026-12-18T01:00:00.000Z');
  assert.deepEqual(movedRem.reminders, [15]);
  assert.equal(movedRem.endIso, null);

  // start 缺失/非法错误码。
  expectError(validateSchedulePatch({ patch: { start: null }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_MISSING);
  expectError(validateSchedulePatch({ patch: { start: '' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_MISSING);
  expectError(validateSchedulePatch({ patch: { start: '   ' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_MISSING);
  for (const start of ['明天九点', '2027-02-30', '2027-02-30T09:00', '2027/03/01 09:00', '2026-02-30', 12345, true]) {
    expectError(validateSchedulePatch({ patch: { start }, existing: PAST_EVENT, now: NOW_MS }), errorCode.TIME_INVALID);
  }
  // 顺序：start 过去 + 提醒非法 → TIME_IN_PAST 先（start 检查先于 reminders/fireAt）。
  expectError(validateSchedulePatch({ patch: { start: '2026-12-16T01:00:00Z', reminders: [-1] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_IN_PAST);
});

test('validateSchedulePatch：改 start 后旧提醒触发已过去 → REMINDER_FIRE_TIME_PAST；同时清空/换未来触发提醒则允许', () => {
  // FUTURE_EVENT 旧提醒 [60,10]；新 start=04:10Z > now，但 fireAt 03:10Z/04:00Z <= now → 拒绝（共 2 条过点，最早 03:10Z）。
  const rejected = expectError(validateSchedulePatch({ patch: { start: '2026-12-17T12:10:00+08:00' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.ok(rejected.message.includes('60'));
  assert.ok(rejected.message.includes('2026-12-17T03:10:00.000Z'));
  assert.ok(rejected.message.includes('2026-12-17T04:00:00.000Z'));
  assert.ok(rejected.message.includes('共 2 条'));
  // 同一 patch 清空提醒 → 最终无 fireAt → 允许。
  const cleared = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-17T12:10:00+08:00', reminders: [] }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.equal(cleared.startIso, '2026-12-17T04:10:00.000Z');
  assert.deepEqual(cleared.reminders, []);
  assert.deepEqual(cleared.patch.reminders, []);
  assert.equal(cleared.endIso, FUTURE_EVENT.end);
  // 同一 patch 把提醒换成未来触发的 [9,0] → 允许（fireAt 04:01Z / 04:10Z > now）。
  const nearOk = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-17T12:10:00+08:00', reminders: [9, 0] }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.deepEqual(nearOk.reminders, [0, 9]);
  // 边界：start=04:20Z，提前 20 分钟 → fireAt===now 拒绝；19 分钟 → 04:01Z 允许。
  expectError(validateSchedulePatch({ patch: { start: '2026-12-17T12:20:00+08:00', reminders: [20] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  const ok19 = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-17T12:20:00+08:00', reminders: [19] }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.deepEqual(ok19.reminders, [19]);
  // 无提醒事件只改 start → 不触发 fireAt。
  expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-17T12:10:00+08:00' }, existing: NEAR_EVENT, now: NOW_MS }));
  // allowPast：仅跳过 fireAt（start<=now 仍拒绝）。
  const allowed = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-17T12:10:00+08:00' }, existing: FUTURE_EVENT, now: NOW_MS, allowPast: true }));
  assert.deepEqual(allowed.reminders, [10, 60]);
  expectError(validateSchedulePatch({ patch: { start: NOW_ISO }, existing: FUTURE_EVENT, now: NOW_MS, allowPast: true }), errorCode.TIME_IN_PAST);
});

test('validateSchedulePatch：触及 reminders 且最终 start 未来 —— 按最终态严格校验 fireAt 边界（上限/范围/重复/全天）', () => {
  // FUTURE_EVENT：start 01:00Z 12-18，距 now 04:00Z 12-17 为 21h=1260 分钟。
  const okMulti = expectPatchOk(validateSchedulePatch({ patch: { reminders: [120, 60, 15, 5, 0] }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.deepEqual(okMulti.reminders, [0, 5, 15, 60, 120]);
  assert.deepEqual(okMulti.patch.reminders, [0, 5, 15, 60, 120]);
  // 1260 → fireAt===now 拒绝；1259 → 04:01Z 允许；1261 → 03:59Z 拒绝。
  expectError(validateSchedulePatch({ patch: { reminders: [1260] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateSchedulePatch({ patch: { reminders: [1261] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  const ok1259 = expectPatchOk(validateSchedulePatch({ patch: { reminders: [1259] }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.deepEqual(ok1259.reminders, [1259]);
  // 多条中部分过点：1280→03:40Z、1290→03:30Z 过点，60→00:00Z 未来；最早过点 1290 写入 message，共 2 条。
  const partial = expectError(validateSchedulePatch({ patch: { reminders: [60, 1280, 1290] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.ok(partial.message.includes('1290'));
  assert.ok(partial.message.includes('2026-12-17T03:30:00.000Z'));
  assert.ok(partial.message.includes('2026-12-17T04:00:00.000Z'));
  assert.ok(partial.message.includes('共 2 条'));
  // [1270] → 03:50Z 过点。
  const one = expectError(validateSchedulePatch({ patch: { reminders: [60, 1270] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.ok(one.message.includes('1270'));
  assert.ok(one.message.includes('2026-12-17T03:50:00.000Z'));
  // 0/10 在 FUTURE_EVENT 都未来（00:50Z / 01:00Z 12-18）→ 允许。
  assert.deepEqual(expectPatchOk(validateSchedulePatch({ patch: { reminders: [0, 10] }, existing: FUTURE_EVENT, now: NOW_MS })).reminders, [0, 10]);
  // 上限/范围/重复/类型：先于 fireAt 校验。
  expectError(validateSchedulePatch({ patch: { reminders: [10, 10] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_DUPLICATE);
  expectError(validateSchedulePatch({ patch: { reminders: [-1] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateSchedulePatch({ patch: { reminders: [10081] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_OUT_OF_RANGE);
  expectError(validateSchedulePatch({ patch: { reminders: [0, 1, 2, 3, 4, 5] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_TOO_MANY);
  expectError(validateSchedulePatch({ patch: { reminders: [1.5] }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_INVALID);
  expectError(validateSchedulePatch({ patch: { reminders: '10' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.REMINDER_INVALID);
  // 全天既有事件：>0 先报 ALL_DAY...；[0] 在 start 未来时允许；[10,10] 重复先于全天语义。
  expectError(validateSchedulePatch({ patch: { reminders: [10] }, existing: ALL_DAY_FUTURE, now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectError(validateSchedulePatch({ patch: { reminders: [10, 10] }, existing: ALL_DAY_FUTURE, now: NOW_MS }), errorCode.REMINDER_DUPLICATE);
  const zeroDay = expectPatchOk(validateSchedulePatch({ patch: { reminders: [0] }, existing: ALL_DAY_FUTURE, now: NOW_MS }));
  assert.deepEqual(zeroDay.reminders, [0]);
  assert.equal(zeroDay.allDay, true);
});

test('validateSchedulePatch：end 不得早于最终 start（改 start / 改 end / 清空 end）', () => {
  // 改 start 到 future 但超过旧 end：END_BEFORE_START（先于 fireAt）。
  expectError(validateSchedulePatch({ patch: { start: '2026-12-18T03:00:00Z' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.END_BEFORE_START);
  // start 与 end 一起改到合法区间：成功并归一（fireAt 02:00Z/02:50Z 12-18 > now）。
  const moved = expectPatchOk(validateSchedulePatch({
    patch: { start: '2026-12-18T03:00:00Z', end: '2026-12-18T04:00:00Z' }, existing: FUTURE_EVENT, now: NOW_MS,
  }));
  assert.equal(moved.startIso, '2026-12-18T03:00:00.000Z');
  assert.equal(moved.endIso, '2026-12-18T04:00:00.000Z');
  assert.equal(moved.patch.start, '2026-12-18T03:00:00.000Z');
  assert.equal(moved.patch.end, '2026-12-18T04:00:00.000Z');
  assert.equal(moved.patch.startMs, Date.parse('2026-12-18T03:00:00Z'));
  assert.equal(moved.patch.endMs, Date.parse('2026-12-18T04:00:00Z'));
  // 改到仍早于旧 end：保留旧 end；fireAt 23:30Z 12-17 > now → 允许。
  const earlier = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-18T00:30:00Z' }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.equal(earlier.startIso, '2026-12-18T00:30:00.000Z');
  assert.equal(earlier.endIso, FUTURE_EVENT.end);
  assert.equal('end' in earlier.patch, false);
  // 改 start 到与旧 end 相同：允许（fireAt 01:00Z/01:50Z 12-18 > now）。
  expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-18T02:00:00Z' }, existing: FUTURE_EVENT, now: NOW_MS }));

  // 只改 end：不触发 fireAt（最终 start 仍 01:00Z 12-18，提醒仍 00:00Z/00:50Z 12-18 未来）。
  expectError(validateSchedulePatch({ patch: { end: '2026-12-18T00:59:59Z' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.END_BEFORE_START);
  expectError(validateSchedulePatch({ patch: { end: '2026-12-17' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.END_BEFORE_START);
  const equal = expectPatchOk(validateSchedulePatch({ patch: { end: '2026-12-18T01:00:00Z' }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.equal(equal.endIso, '2026-12-18T01:00:00.000Z');
  assert.equal(equal.endIso, equal.startIso);

  // end:null 清空，不参与比较；清空后 start 可任意后移。
  const cleared = expectPatchOk(validateSchedulePatch({ patch: { end: null }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.equal(cleared.endIso, null);
  assert.equal(cleared.patch.end, null);
  assert.equal(cleared.patch.endMs, null);
  assert.equal(cleared.startIso, FUTURE_EVENT.start);
  const noEnd = { ...FUTURE_EVENT, end: null };
  const shifted = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-19T01:00:00Z' }, existing: noEnd, now: NOW_MS }));
  assert.equal(shifted.startIso, '2026-12-19T01:00:00.000Z');
  assert.equal(shifted.endIso, null);
  const clearAndMove = expectPatchOk(validateSchedulePatch({
    patch: { start: '2026-12-19T01:00:00Z', end: null }, existing: FUTURE_EVENT, now: NOW_MS,
  }));
  assert.equal(clearAndMove.startIso, '2026-12-19T01:00:00.000Z');
  assert.equal(clearAndMove.endIso, null);
  assert.equal(clearAndMove.patch.end, null);

  // end 不可解析。
  expectError(validateSchedulePatch({ patch: { end: 'abc' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateSchedulePatch({ patch: { end: '' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateSchedulePatch({ patch: { end: '2026-02-30' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateSchedulePatch({ patch: { end: '2027-02-30' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateSchedulePatch({ patch: { end: 123 }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.TIME_INVALID);
});

test('validateSchedulePatch：allDay 切换校验（最终 allDay 下 start 当地 00:00；过期事件只切 allDay 不做 TIME_IN_PAST）', () => {
  // 定时→全天：原 09:00 不是当地 00:00 → 拒绝（不提供 start 也校验）。
  expectError(validateSchedulePatch({ patch: { allDay: true }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.ALL_DAY_TIME_INVALID);
  expectError(validateSchedulePatch({ patch: { allDay: true, start: '2026-12-18T09:00+08:00' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.ALL_DAY_TIME_INVALID);
  // 同时给合法当地 00:00 start：午夜通过；但旧提醒 [60,10] 在最终全天状态下非法 → 拒绝。
  expectError(validateSchedulePatch({ patch: { allDay: true, start: '2026-12-18' }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  // 同时给合法 00:00 start 并把提醒清为 [0]：允许（fireAt=16:00Z 12-17 > now）。
  const switched = expectPatchOk(validateSchedulePatch({ patch: { allDay: true, start: '2026-12-18', reminders: [0] }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.equal(switched.allDay, true);
  assert.equal(switched.startIso, '2026-12-17T16:00:00.000Z');
  assert.equal(switched.patch.allDay, true);
  assert.equal(switched.patch.start, '2026-12-17T16:00:00.000Z');
  assert.deepEqual(switched.patch.reminders, [0]);
  assert.equal(switched.endIso, FUTURE_EVENT.end);
  expectPatchOk(validateSchedulePatch({ patch: { allDay: true, start: '2026-12-17T16:00:00Z', reminders: [] }, existing: FUTURE_EVENT, now: NOW_MS }));

  // 全天→定时（reminders 为空）：允许；重复置 true 允许。
  const unset = expectPatchOk(validateSchedulePatch({ patch: { allDay: false }, existing: ALL_DAY_FUTURE, now: NOW_MS }));
  assert.equal(unset.allDay, false);
  assert.equal(unset.startIso, ALL_DAY_FUTURE.start);
  assert.equal(unset.patch.allDay, false);
  assert.equal(expectPatchOk(validateSchedulePatch({ patch: { allDay: true }, existing: ALL_DAY_FUTURE, now: NOW_MS })).allDay, true);

  // 全天事件只改 start 但未改 allDay：最终仍全天 → 新 start 必须当地 00:00。
  // 取仍在旧 end（12-18T16:00Z）内的非午夜时刻 → 先命中 ALL_DAY_TIME_INVALID；超出旧 end 则先 END_BEFORE_START。
  expectError(validateSchedulePatch({ patch: { start: '2026-12-18T09:00:00+08:00' }, existing: ALL_DAY_FUTURE, now: NOW_MS }), errorCode.ALL_DAY_TIME_INVALID);
  expectError(validateSchedulePatch({ patch: { start: '2026-12-19T09:00:00+08:00' }, existing: ALL_DAY_FUTURE, now: NOW_MS }), errorCode.END_BEFORE_START);
  const movedDay = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-19' }, existing: ALL_DAY_FUTURE, now: NOW_MS }));
  assert.equal(movedDay.startIso, '2026-12-18T16:00:00.000Z');
  assert.equal(movedDay.allDay, true);
  assert.equal(movedDay.endIso, '2026-12-18T16:00:00.000Z'); // 与最终 start 相等：允许
  assert.equal(movedDay.patch.start, '2026-12-18T16:00:00.000Z');
  expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-18' }, existing: ALL_DAY_FUTURE, now: NOW_MS }));

  // 过期事件：只切 allDay（不提供 start）→ 不做 TIME_IN_PAST，但午夜约束仍生效。
  assert.equal(expectPatchOk(validateSchedulePatch({ patch: { allDay: true }, existing: ALL_DAY_PAST, now: NOW_MS })).allDay, true);
  assert.equal(expectPatchOk(validateSchedulePatch({ patch: { allDay: false }, existing: ALL_DAY_PAST, now: NOW_MS })).allDay, false);
  expectError(validateSchedulePatch({ patch: { allDay: true }, existing: PAST_EVENT, now: NOW_MS }), errorCode.ALL_DAY_TIME_INVALID); // 09:00 非午夜
  // 过期事件同时把 start 改到过去 → 仍先按「patch 含 start」判 TIME_IN_PAST。
  expectError(validateSchedulePatch({ patch: { allDay: true, start: '2026-12-10' }, existing: ALL_DAY_PAST, now: NOW_MS }), errorCode.TIME_IN_PAST);

  // 过期全天 + [0] 提醒：patch 触及 allDay → 最终态 fireAt<=now → REMINDER_FIRE_TIME_PAST；同时清空提醒则允许。
  expectError(validateSchedulePatch({ patch: { allDay: true }, existing: ALL_DAY_PAST_ZERO, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  expectError(validateSchedulePatch({ patch: { allDay: false }, existing: ALL_DAY_PAST_ZERO, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  const pastZeroCleared = expectPatchOk(validateSchedulePatch({ patch: { allDay: true, reminders: [] }, existing: ALL_DAY_PAST_ZERO, now: NOW_MS }));
  assert.equal(pastZeroCleared.allDay, true);
  assert.deepEqual(pastZeroCleared.reminders, []);
  // 只改 title：不触及 → 允许（旧 [0] 原样带出）。
  const pastZeroTitle = expectPatchOk(validateSchedulePatch({ patch: { title: 'x' }, existing: ALL_DAY_PAST_ZERO, now: NOW_MS }));
  assert.deepEqual(pastZeroTitle.reminders, [0]);
  assert.equal(pastZeroTitle.allDay, true);

  // allDay 非布尔（含 null/数字/字符串）拒绝。
  for (const allDay of ['yes', 'false', 1, 0, null, {}]) {
    expectError(validateSchedulePatch({ patch: { allDay }, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.ALL_DAY_INVALID);
  }
  // 全天事件的 end 早于 start 同样拒绝。
  expectError(validateSchedulePatch({ patch: { end: '2026-12-17T00:00:00Z' }, existing: ALL_DAY_FUTURE, now: NOW_MS }), errorCode.END_BEFORE_START);
});

test('validateSchedulePatch：allDay/reminders 触及时的最终态 fireAt（近边界、旧数据、全天 0 分钟）', () => {
  // 全天未来 + [0]：fireAt=start=16:00Z 12-17 > now → 触及 allDay / reminders 均允许。
  expectPatchOk(validateSchedulePatch({ patch: { allDay: true }, existing: ALL_DAY_FUTURE_ZERO, now: NOW_MS }));
  expectPatchOk(validateSchedulePatch({ patch: { reminders: [0] }, existing: ALL_DAY_FUTURE_ZERO, now: NOW_MS }));
  expectPatchOk(validateSchedulePatch({ patch: { allDay: true, reminders: [0] }, existing: ALL_DAY_FUTURE, now: NOW_MS }));
  // 全天→定时并给多提醒：最终 start=16:00Z 12-17，提前 10/5 分钟 → 15:50Z/15:55Z > now → 允许。
  const timed = expectPatchOk(validateSchedulePatch({ patch: { allDay: false, reminders: [10, 5] }, existing: ALL_DAY_FUTURE, now: NOW_MS }));
  assert.equal(timed.allDay, false);
  assert.deepEqual(timed.reminders, [5, 10]);
  assert.deepEqual(timed.patch.reminders, [5, 10]);

  // 近边界定时事件 NEAR_EVENT：start=04:10Z（now+10min），reminders []。
  const okZero = expectPatchOk(validateSchedulePatch({ patch: { reminders: [0] }, existing: NEAR_EVENT, now: NOW_MS }));
  assert.deepEqual(okZero.reminders, [0]); // fireAt 04:10Z > now
  expectError(validateSchedulePatch({ patch: { reminders: [10] }, existing: NEAR_EVENT, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST); // fireAt===now
  const okNine = expectPatchOk(validateSchedulePatch({ patch: { reminders: [9] }, existing: NEAR_EVENT, now: NOW_MS }));
  assert.deepEqual(okNine.reminders, [9]); // 04:01Z > now
  // 仅触及 allDay（本身已是 false）且最终无提醒 → 允许。
  expectPatchOk(validateSchedulePatch({ patch: { allDay: false }, existing: NEAR_EVENT, now: NOW_MS }));
  // 近边界旧提醒 [10]（fireAt===now）：只改 title → 不触发 fireAt → 允许；触及 allDay → 最终态拒绝；换 reminders [9] → 允许。
  const nearOld = { ...NEAR_EVENT, reminders: [10] };
  const nearTitle = expectPatchOk(validateSchedulePatch({ patch: { title: '只看标题' }, existing: nearOld, now: NOW_MS }));
  assert.deepEqual(nearTitle.reminders, [10]);
  expectError(validateSchedulePatch({ patch: { allDay: false }, existing: nearOld, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  const nearReplaced = expectPatchOk(validateSchedulePatch({ patch: { reminders: [9] }, existing: nearOld, now: NOW_MS }));
  assert.deepEqual(nearReplaced.reminders, [9]);
  // 近边界事件改 allDay=true → 非当地 00:00 → ALL_DAY_TIME_INVALID（先于 fireAt）。
  expectError(validateSchedulePatch({ patch: { allDay: true }, existing: nearOld, now: NOW_MS }), errorCode.ALL_DAY_TIME_INVALID);

  // 旧脏数据：allDay=true 却含 >0 提醒 [10]（start=16:00Z 12-17，fireAt 15:50Z > now）。
  const legacyAllDay = { ...ALL_DAY_FUTURE, reminders: [10] };
  const titleOnly = expectPatchOk(validateSchedulePatch({ patch: { title: '改标题' }, existing: legacyAllDay, now: NOW_MS }));
  assert.deepEqual(titleOnly.reminders, [10]);
  assert.equal(titleOnly.allDay, true);
  expectError(validateSchedulePatch({ patch: { allDay: true }, existing: legacyAllDay, now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectError(validateSchedulePatch({ patch: { reminders: [10] }, existing: legacyAllDay, now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  // 切回定时：最终 allDay=false，fireAt=15:50Z > now → 允许，原提醒保留。
  const legacyTimed = expectPatchOk(validateSchedulePatch({ patch: { allDay: false }, existing: legacyAllDay, now: NOW_MS }));
  assert.equal(legacyTimed.allDay, false);
  assert.deepEqual(legacyTimed.reminders, [10]);

  // 普通未来事件多提醒：fireAt 00:00Z 12-18 起（提前 120 分钟）> now → 允许。
  const addMany = expectPatchOk(validateSchedulePatch({ patch: { reminders: [120, 60, 15, 5] }, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.deepEqual(addMany.reminders, [5, 15, 60, 120]);
});

test('validateSchedulePatch：空 patch 允许并带出合并状态；patch/existing/now 非法拒绝；巨大 now/ms 不抛 RangeError', () => {
  const empty = expectPatchOk(validateSchedulePatch({ patch: {}, existing: FUTURE_EVENT, now: NOW_MS }));
  assert.deepEqual(empty.patch, {});
  assert.equal(empty.startIso, FUTURE_EVENT.start);
  assert.equal(empty.endIso, FUTURE_EVENT.end);
  assert.equal(empty.allDay, false);
  assert.deepEqual(empty.reminders, [10, 60]);
  assert.equal(empty.startMs, Date.parse(FUTURE_EVENT.start));

  for (const patch of [undefined, null, [], 'title', 42, true]) {
    expectError(validateSchedulePatch({ patch, existing: FUTURE_EVENT, now: NOW_MS }), errorCode.PATCH_INVALID);
  }
  expectError(validateSchedulePatch(), errorCode.PATCH_INVALID);
  expectError(validateSchedulePatch({ patch: { title: 'x' } }), errorCode.EXISTING_INVALID);
  for (const existing of [null, [], 'x', {}, { start: 'bad' }, { start: FUTURE_EVENT.start, end: 'bad' }, { start: '2027-02-30' }, { start: '2027/03/01 09:00' }]) {
    expectError(validateSchedulePatch({ patch: { title: 'x' }, existing, now: NOW_MS }), errorCode.EXISTING_INVALID);
  }
  // 巨大有限 now → NOW_INVALID（不抛 RangeError）；即使只改 title 也先校验 now。
  for (const now of [1e20, -1e20, 8.64e15 + 1, NaN, Infinity, 'not-a-date', '2027-02-30']) {
    assert.doesNotThrow(() => validateSchedulePatch({ patch: { title: 'x' }, existing: PAST_EVENT, now }));
    expectError(validateSchedulePatch({ patch: { title: 'x' }, existing: PAST_EVENT, now }), errorCode.NOW_INVALID);
  }
  expectError(validateSchedulePatch({ patch: { title: 'x' }, existing: PAST_EVENT, now: NOW_MS, timeZone: 'Mars/Olympus' }), errorCode.TIMEZONE_INVALID);
  // existing 的 startMs/endMs 巨大有限值 → EXISTING_INVALID（不抛 RangeError）。
  assert.doesNotThrow(() => validateSchedulePatch({ patch: { title: 'x' }, existing: { startMs: 1e20, allDay: false, reminders: [] }, now: NOW_MS }));
  expectError(validateSchedulePatch({ patch: { title: 'x' }, existing: { startMs: 1e20, allDay: false, reminders: [] }, now: NOW_MS }), errorCode.EXISTING_INVALID);
  expectError(validateSchedulePatch({ patch: { title: 'x' }, existing: { start: FUTURE_EVENT.start, endMs: 1e20, allDay: false, reminders: [] }, now: NOW_MS }), errorCode.EXISTING_INVALID);
  expectError(validateSchedulePatch({ patch: { title: 'x' }, existing: { startMs: NaN, allDay: false, reminders: [] }, now: NOW_MS }), errorCode.EXISTING_INVALID);

  // 只改 title 且事件过期：不传 now（默认当前真实时间）仍允许。
  const noNow = expectPatchOk(validateSchedulePatch({ patch: { title: '仅标题' }, existing: PAST_EVENT }));
  assert.equal(noNow.startIso, PAST_EVENT.start);
});

test('validateSchedulePatch：existing 兼容数据库行形状与 startMs/endMs 数值形状', () => {
  // DB 行：start_at 12-17T16:00Z（上海 12-18 00:00 全天）、all_day=1、reminders_json='[0]'、end_at=null。
  const row = {
    id: 'cal-row', title: '行数据', start_at: '2026-12-17T16:00:00.000Z', end_at: null, all_day: 1,
    reminders_json: '[0]', repeat_rule: null,
  };
  const renamed = expectPatchOk(validateSchedulePatch({ patch: { title: '行改名' }, existing: row, now: NOW_MS }));
  assert.equal(renamed.allDay, true);
  assert.equal(renamed.startIso, '2026-12-17T16:00:00.000Z');
  assert.equal(renamed.endIso, null);
  assert.deepEqual(renamed.reminders, [0]);
  assert.equal(renamed.startMs, Date.parse('2026-12-17T16:00:00Z'));
  expectError(validateSchedulePatch({ patch: { reminders: [10] }, existing: row, now: NOW_MS }), errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START);
  expectPatchOk(validateSchedulePatch({ patch: { reminders: [0] }, existing: row, now: NOW_MS }));

  // 定时行（all_day=0）：12-18 09:00–10:00 上海；reminders_json 正常解析。
  const timedRow = {
    start_at: '2026-12-18T01:00:00.000Z', end_at: '2026-12-18T02:00:00.000Z', all_day: 0,
    reminders_json: '[10080,0]',
  };
  const rowPatched = expectPatchOk(validateSchedulePatch({ patch: { reminders: [1259] }, existing: timedRow, now: NOW_MS }));
  assert.equal(rowPatched.allDay, false);
  assert.deepEqual(rowPatched.reminders, [1259]);
  expectError(validateSchedulePatch({ patch: { reminders: [1260] }, existing: timedRow, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);
  const rowTitle = expectPatchOk(validateSchedulePatch({ patch: { title: '行只改标题' }, existing: timedRow, now: NOW_MS }));
  assert.deepEqual(rowTitle.reminders, [0, 10080]); // 旧行原样带出（只读排序）
  assert.equal(rowTitle.endIso, '2026-12-18T02:00:00.000Z');

  const msExisting = {
    startMs: Date.parse('2026-12-18T01:00:00Z'), endMs: Date.parse('2026-12-18T02:00:00Z'),
    allDay: false, reminders: [5],
  };
  const msPatched = expectPatchOk(validateSchedulePatch({ patch: { title: 'ms' }, existing: msExisting, now: NOW_MS }));
  assert.equal(msPatched.startIso, '2026-12-18T01:00:00.000Z');
  assert.equal(msPatched.endIso, '2026-12-18T02:00:00.000Z');
  assert.deepEqual(msPatched.reminders, [5]);
  expectError(validateSchedulePatch({ patch: { start: '2026-12-18T03:00:00Z' }, existing: msExisting, now: NOW_MS }), errorCode.END_BEFORE_START);
  // ms 形状同样受 fireAt 约束：60 分钟 → 00:00Z 12-18 未来允许；1260 分钟 → fireAt===now 拒绝。
  assert.deepEqual(expectPatchOk(validateSchedulePatch({ patch: { reminders: [60] }, existing: msExisting, now: NOW_MS })).reminders, [60]);
  expectError(validateSchedulePatch({ patch: { reminders: [1260] }, existing: msExisting, now: NOW_MS }), errorCode.REMINDER_FIRE_TIME_PAST);

  // reminders_json 非法/非数组 → 按空处理；all_day=0 → 定时。
  const looseRow = { start_at: '2026-12-18T01:00:00.000Z', end_at: '2026-12-18T02:00:00.000Z', all_day: 0, reminders_json: 'not-json' };
  const loose = expectPatchOk(validateSchedulePatch({ patch: { reminders: [60] }, existing: looseRow, now: NOW_MS }));
  assert.equal(loose.allDay, false);
  assert.deepEqual(loose.reminders, [60]);
});

// ---------------------------------------------------------------------------
// 固定 now 的跨日边界（Asia/Shanghai 当地日 vs UTC 日）
// ---------------------------------------------------------------------------

test('跨日边界：now=当地 23:30 时，上海次日 00:00 是未来；start===now 拒绝', () => {
  const now = Date.parse('2026-12-17T23:30:00+08:00'); // = 2026-12-17T15:30:00Z
  assert.equal(now, Date.parse('2026-12-17T15:30:00Z'));
  // 上海 12-17 当天 00:00（= 12-16T16:00Z）已过去。
  expectError(validateNewSchedule({ start: '2026-12-17', now }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-16', now }), errorCode.TIME_IN_PAST);
  // 上海 12-18 当天 00:00（= 12-17T16:00Z，UTC 仍是 12-17）仅晚 30 分钟 → 允许。
  const nextDay = expectNewOk(validateNewSchedule({ start: '2026-12-18', now }));
  assert.equal(nextDay.startIso, '2026-12-17T16:00:00.000Z');
  assert.equal(nextDay.startMs, Date.parse('2026-12-17T16:00:00Z'));
  assert.equal(validateNewSchedule({ start: '2026-12-18T00:00:00+08:00', now }).ok, true);
  // 23:29:59 过去；23:30:00 相等 → 拒绝；23:30:01 未来允许。
  expectError(validateNewSchedule({ start: '2026-12-17T23:29:59+08:00', now }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-17T23:30:00+08:00', now }), errorCode.TIME_IN_PAST);
  const plus = expectNewOk(validateNewSchedule({ start: '2026-12-17T23:30:01+08:00', now }));
  assert.equal(plus.startIso, '2026-12-17T15:30:01.000Z');
  // UTC 表示下同一瞬时。
  expectError(validateNewSchedule({ start: '2026-12-17T15:29:59Z', now }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-17T15:30:00Z', now }), errorCode.TIME_IN_PAST);
  expectNewOk(validateNewSchedule({ start: '2026-12-17T15:30:01Z', now }));
  // 全天：上海 12-18 00:00 是未来 → 允许（含 0 分钟提醒，fireAt=16:00Z > 15:30Z）；上海 12-17 已过去。
  const allDay = expectNewOk(validateNewSchedule({ start: '2026-12-18', allDay: true, now }));
  assert.equal(allDay.startIso, '2026-12-17T16:00:00.000Z');
  const allDayZero = expectNewOk(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now }));
  assert.deepEqual(allDayZero.reminders, [0]);
  expectError(validateNewSchedule({ start: '2026-12-17', allDay: true, now }), errorCode.TIME_IN_PAST);
});

test('跨日边界：now=UTC 12-17T16:30（上海 12-18 00:30）时，上海 12-18 已过去、12-19 才未来', () => {
  const now = Date.parse('2026-12-17T16:30:00Z'); // 上海 2026-12-18 00:30
  expectError(validateNewSchedule({ start: '2026-12-18', now }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-18T00:00:00+08:00', now }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-18T00:15:00+08:00', now }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-17T16:29:59Z', now }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-17T16:30:00Z', now }), errorCode.TIME_IN_PAST); // 相等拒绝
  expectNewOk(validateNewSchedule({ start: '2026-12-17T16:30:01Z', now }));
  const next = expectNewOk(validateNewSchedule({ start: '2026-12-19', now }));
  assert.equal(next.startIso, '2026-12-18T16:00:00.000Z');
  // UTC 日期还是 12-17，但上海是 12-18：12-18 当地 07:59（= 12-17T23:59Z）已未来。
  const morning = expectNewOk(validateNewSchedule({ start: '2026-12-17T23:59:00Z', now }));
  assert.equal(morning.startIso, '2026-12-17T23:59:00.000Z');
  expectNewOk(validateNewSchedule({ start: '2026-12-18T07:00:00+08:00', now }));
});

test('跨日边界：now 恰为上海当地 00:00 时 start===now 拒绝、+1ms 允许；全天 0 分钟 fireAt 同界', () => {
  const midnight = Date.parse('2026-12-17T16:00:00Z'); // 上海 2026-12-18 00:00:00
  // 相等拒绝（全天 / 全天+[0] / 普通+[0]）。
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, now: midnight }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: midnight }), errorCode.TIME_IN_PAST);
  expectError(validateNewSchedule({ start: '2026-12-17T16:00:00Z', reminders: [0], now: midnight }), errorCode.TIME_IN_PAST);
  // +1ms：普通事件 [0] / 无提醒允许（fireAt=start>now）。
  const plusOne = expectNewOk(validateNewSchedule({ start: '2026-12-17T16:00:00.001Z', reminders: [0], now: midnight }));
  assert.equal(plusOne.startMs, midnight + 1);
  assert.deepEqual(plusOne.reminders, [0]);
  assert.equal(expectNewOk(validateNewSchedule({ start: '2026-12-17T16:00:00.001Z', now: midnight })).startMs, midnight + 1);
  // 早 1ms → 过去。
  expectError(validateNewSchedule({ start: '2026-12-17T15:59:59.999Z', now: midnight }), errorCode.TIME_IN_PAST);
  // now = 午夜前 1ms：全天 [0] 的 fireAt=start=16:00Z > now → 允许。
  const justBefore = expectNewOk(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: midnight - 1 }));
  assert.equal(justBefore.startMs, midnight);
  assert.deepEqual(justBefore.reminders, [0]);
  // now=午夜：次日全天 [0] 合法（fireAt=次日 00:00 > now）；当日全天已过去。
  const next = expectNewOk(validateNewSchedule({ start: '2026-12-19', allDay: true, reminders: [0], now: midnight }));
  assert.equal(next.startIso, '2026-12-18T16:00:00.000Z');
  const justAfter = midnight + 1000;
  expectError(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: justAfter }), errorCode.TIME_IN_PAST);
  expectNewOk(validateNewSchedule({ start: '2026-12-19', allDay: true, now: justAfter }));
  // 23:00 上海时：次日全天 [0] fireAt=16:00Z > 15:00Z → 允许；当日全天已过去。
  const beforeMidnight = Date.parse('2026-12-17T23:00:00+08:00');
  const dayBefore = expectNewOk(validateNewSchedule({ start: '2026-12-18', allDay: true, reminders: [0], now: beforeMidnight }));
  assert.equal(dayBefore.startMs, Math.max(Date.parse('2026-12-17T16:00:00Z')));
  expectError(validateNewSchedule({ start: '2026-12-17', allDay: true, now: beforeMidnight }), errorCode.TIME_IN_PAST);
});

test('跨日边界：跨年/闰日按上海当地日历推进；非法日期（2027-02-30）不滚动', () => {
  const nye = Date.parse('2026-12-31T23:30:00+08:00');
  expectError(validateNewSchedule({ start: '2026-12-31', now: nye }), errorCode.TIME_IN_PAST);
  const newYear = expectNewOk(validateNewSchedule({ start: '2027-01-01', allDay: true, now: nye }));
  assert.equal(newYear.startIso, '2026-12-31T16:00:00.000Z');
  expectNewOk(validateNewSchedule({ start: '2027-01-01T00:00:00+08:00', now: nye }));

  const leapEve = Date.parse('2028-02-28T23:30:00+08:00');
  expectError(validateNewSchedule({ start: '2028-02-28', now: leapEve }), errorCode.TIME_IN_PAST);
  const leapDay = expectNewOk(validateNewSchedule({ start: '2028-02-29', allDay: true, now: leapEve }));
  assert.equal(leapDay.startIso, '2028-02-28T16:00:00.000Z');
  expectNewOk(validateNewSchedule({ start: '2028-02-29T09:00+08:00', now: leapEve }));
  // 非闰年 2 月 29 / 2 月 30 / 超范围日期：TIME_INVALID（不会滚到 3 月）。
  expectError(validateNewSchedule({ start: '2026-02-29', allDay: true, now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateNewSchedule({ start: '2027-02-29', now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateNewSchedule({ start: '2027-02-30', now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateNewSchedule({ start: '2027-02-30T09:00+08:00', now: NOW_MS }), errorCode.TIME_INVALID);
  expectError(validateNewSchedule({ start: '2027-04-31', now: NOW_MS }), errorCode.TIME_INVALID);
});

test('跨日边界：patch 在固定 now=当地 23:30 下按上海日历判过去/未来（严格）', () => {
  const now = Date.parse('2026-12-17T23:30:00+08:00');
  const existing = { id: 'cal-b', title: '边界', start: '2026-12-17T16:30:00.000Z', end: null, allDay: false, reminders: [] };
  // 改到上海 12-17 00:00（= 12-16T16:00Z）→ 过去。
  expectError(validateSchedulePatch({ patch: { start: '2026-12-17' }, existing, now }), errorCode.TIME_IN_PAST);
  expectError(validateSchedulePatch({ patch: { start: '2026-12-17T23:29:59+08:00' }, existing, now }), errorCode.TIME_IN_PAST);
  // 恰好 now → 拒绝（严格未来）。
  expectError(validateSchedulePatch({ patch: { start: '2026-12-17T23:30:00+08:00' }, existing, now }), errorCode.TIME_IN_PAST);
  expectError(validateSchedulePatch({ patch: { start: '2026-12-17T15:30:00Z' }, existing, now }), errorCode.TIME_IN_PAST);
  // 晚 1 秒 / 次日 00:00 → 允许。
  const plus = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-17T23:30:01+08:00' }, existing, now }));
  assert.equal(plus.startIso, '2026-12-17T15:30:01.000Z');
  const next = expectPatchOk(validateSchedulePatch({ patch: { start: '2026-12-18' }, existing, now }));
  assert.equal(next.startIso, '2026-12-17T16:00:00.000Z');
  assert.equal(next.patch.start, '2026-12-17T16:00:00.000Z');
  // 全天切换：上海 12-18 00:00 合法；上海 12-17 已过去（先报 TIME_IN_PAST）。reminders 为空 → 无 fireAt。
  expectError(validateSchedulePatch({ patch: { allDay: true, start: '2026-12-17' }, existing, now }), errorCode.TIME_IN_PAST);
  const allDay = expectPatchOk(validateSchedulePatch({ patch: { allDay: true, start: '2026-12-18' }, existing, now }));
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.startIso, '2026-12-17T16:00:00.000Z');
});

test('跨日边界：patch 提醒触发时刻（上海 23:30 → 次日 00:30 的 fireAt 边界）', () => {
  // now=上海 12-17 23:30（15:30Z）；existing start=上海 12-18 00:30（16:30Z），距 now 正好 60 分钟。
  const nowA = Date.parse('2026-12-17T15:30:00Z');
  const exA = { start: '2026-12-18T00:30:00+08:00', end: null, allDay: false, reminders: [] };
  expectError(validateSchedulePatch({ patch: { reminders: [60] }, existing: exA, now: nowA }), errorCode.REMINDER_FIRE_TIME_PAST); // fireAt===now
  assert.deepEqual(expectPatchOk(validateSchedulePatch({ patch: { reminders: [59] }, existing: exA, now: nowA })).reminders, [59]);
  assert.deepEqual(expectPatchOk(validateSchedulePatch({ patch: { reminders: [0] }, existing: exA, now: nowA })).reminders, [0]);

  // now=UTC 12-17T16:30（上海 12-18 00:30）；existing start=上海 12-18 01:30（17:30Z），同样距 60 分钟。
  const nowB = Date.parse('2026-12-17T16:30:00Z');
  const exB = { start: '2026-12-18T01:30:00+08:00', end: null, allDay: false, reminders: [] };
  expectError(validateSchedulePatch({ patch: { reminders: [60] }, existing: exB, now: nowB }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.deepEqual(expectPatchOk(validateSchedulePatch({ patch: { reminders: [59] }, existing: exB, now: nowB })).reminders, [59]);
  assert.deepEqual(expectPatchOk(validateSchedulePatch({ patch: { reminders: [0] }, existing: exB, now: nowB })).reminders, [0]);

  // 已过 start 的跨日事件（上海 12-18 00:10 = 16:10Z < nowB 16:30Z）：加 [0] → fireAt 已过 → 拒绝；清空 → 允许；只改 title → 允许。
  const exC = { start: '2026-12-18T00:10:00+08:00', end: null, allDay: false, reminders: [0] };
  expectError(validateSchedulePatch({ patch: { reminders: [0] }, existing: exC, now: nowB }), errorCode.REMINDER_FIRE_TIME_PAST);
  assert.deepEqual(expectPatchOk(validateSchedulePatch({ patch: { reminders: [] }, existing: exC, now: nowB })).reminders, []);
  assert.equal(expectPatchOk(validateSchedulePatch({ patch: { title: '跨日只改名' }, existing: exC, now: nowB })).startIso, '2026-12-17T16:10:00.000Z');
});

// ---------------------------------------------------------------------------
// 本机时区无关性（子进程切换 TZ）
// ---------------------------------------------------------------------------

test('不依赖本机时区：TZ=UTC / America/New_York / Asia/Shanghai / Pacific/Kiritimati 下结果一致', () => {
  const script = [
    'import { validateNewSchedule, resolveNowInstant } from ' + JSON.stringify(MODULE_URL) + ';',
    'const now = "2026-12-17T12:00:00+08:00";',
    'const out = {};',
    'out.naive = validateNewSchedule({ start: "2026-12-18T09:00", now });',
    'out.midnightLocal = validateNewSchedule({ start: "2026-12-18T00:00", allDay: true, now });',
    'out.dateOnly = validateNewSchedule({ start: "2026-12-18", now });',
    'out.zuluAsAllDay = validateNewSchedule({ start: "2026-12-18T00:00:00Z", allDay: true, now });',
    'out.fire = validateNewSchedule({ start: "2026-12-18T09:00", reminders: [60], now });',
    'out.nowNaive = resolveNowInstant("2026-12-17T12:00:00");',
    'out.hostNaive = new Date("2026-12-18T09:00").toISOString();',
    'process.stdout.write(JSON.stringify(out));',
  ].join('\n');
  // 各 TZ 下 Date 的 host-local 解析结果（证明子进程 TZ 确实生效、且我们的模块不受其影响）。
  const hostNaiveByTz = {
    'UTC': '2026-12-18T09:00:00.000Z',
    'America/New_York': '2026-12-18T14:00:00.000Z',
    'Asia/Shanghai': '2026-12-18T01:00:00.000Z',
    'Pacific/Kiritimati': '2026-12-17T19:00:00.000Z',
  };
  for (const [tz, expectedHostNaive] of Object.entries(hostNaiveByTz)) {
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    const out = JSON.parse(stdout);
    assert.equal(out.hostNaive, expectedHostNaive, 'TZ=' + tz + ' 的 host-local Date 解析应随环境变化');
    assert.equal(out.naive.ok, true, 'TZ=' + tz);
    assert.equal(out.naive.startIso, '2026-12-18T01:00:00.000Z', 'TZ=' + tz + ' 本地 09:00 应按上海解释');
    assert.equal(out.midnightLocal.ok, true, 'TZ=' + tz);
    assert.equal(out.midnightLocal.startIso, '2026-12-17T16:00:00.000Z', 'TZ=' + tz + ' 本地 00:00 应按上海解释');
    assert.equal(out.dateOnly.ok, true, 'TZ=' + tz);
    assert.equal(out.dateOnly.startIso, '2026-12-17T16:00:00.000Z', 'TZ=' + tz);
    assert.equal(out.zuluAsAllDay.ok, false, 'TZ=' + tz + ' 00:00Z 不是上海全天整点');
    assert.equal(out.zuluAsAllDay.code, 'ALL_DAY_TIME_INVALID', 'TZ=' + tz);
    assert.equal(out.fire.ok, true, 'TZ=' + tz + ' 提前 60 分钟仍未来');
    assert.equal(out.fire.startIso, '2026-12-18T01:00:00.000Z', 'TZ=' + tz);
    assert.equal(out.nowNaive.ok, true, 'TZ=' + tz);
    assert.equal(out.nowNaive.iso, '2026-12-17T04:00:00.000Z', 'TZ=' + tz + ' now 无偏移应按上海解释');
  }
});
