// 日程时间契约（Phase 1 稳定性收敛，2026-12-17）：确定性时间策略校验。
// 纯函数、零 IO、零模型调用、不解析自然语言：
//   · 新建 validateNewSchedule({start,end,allDay,reminders,now,timeZone})；
//   · 局部更新 validateSchedulePatch({patch,existing,now,timeZone})；
//   · 提醒偏移纯助手 validateReminderOffsets({allDay,reminders})；
//   · 提醒触发时刻 validateReminderFireTimes / reminderFireAtMs、now 解析 resolveNowInstant、错误码常量 errorCode。
// 时区口径：所有「本地墙上时间」解析与「全天当地 00:00」判定都用 Intl.DateTimeFormat + 显式 IANA 时区
// （默认 Asia/Shanghai），不调用 Date 的 host-local 字符串解析，因此结果与本机 TZ 无关；输出统一为
// UTC ISO（Z）与 epoch ms。归 shared-contract，供 Phase 1 工具/执行层在写库前调用。
//
// 输入时间格式（其余一律 TIME_INVALID，不做兜底 Date.parse）：
//   1) 带明确偏移的 ISO 8601：2026-12-18T09:00:00+08:00 / 2026-12-18T01:00:00Z / 2026-12-18 09:00+0800；
//   2) 本地日期时间（无偏移，按 timeZone 墙上时间解释）：2026-12-18T09:00 / 2026-12-18 09:00:00.250；
//   3) 纯日期 YYYY-MM-DD：按 timeZone 当日 00:00:00.000 解释（与 eventContract.parseEventInstant 的日期口径一致）。
// 支持年份 1000–9999；非法日历日期（如 2026-02-30）显式拒绝，不依赖 Date 的溢出归一。

export const DEFAULT_TIME_ZONE = 'Asia/Shanghai';

// 提醒上限与 calendar/reminders.js 对齐（REMINDER_MAX_COUNT=5、REMINDER_MAX_MINUTES=10080）。本文件保持零 import，
// 不直接依赖 reminders.js；测试里断言两组常量相等，防口径漂移。
export const REMINDER_MAX_COUNT = 5;
export const REMINDER_MAX_MINUTES = 7 * 24 * 60;

// 错误码常量：所有失败结果都是 {ok:false, code, message}，code 必为下列之一。
export const errorCode = Object.freeze({
  TIME_MISSING: 'TIME_MISSING', // start（或补丁里的 start）缺失 / 空白
  TIME_INVALID: 'TIME_INVALID', // 时间不是受支持的格式、日期非法或本地时间不存在
  TIME_IN_PAST: 'TIME_IN_PAST', // start 不晚于 now（严格 start > now；新建必查；补丁仅在提供 start 时查）
  END_BEFORE_START: 'END_BEFORE_START', // end 早于最终 start（end === start 允许）
  ALL_DAY_INVALID: 'ALL_DAY_INVALID', // allDay 不是布尔值
  ALL_DAY_TIME_INVALID: 'ALL_DAY_TIME_INVALID', // 全天日程的 start 不是 timeZone 当地 00:00:00.000
  REMINDER_INVALID: 'REMINDER_INVALID', // reminders 不是数组，或元素不是整数
  REMINDER_DUPLICATE: 'REMINDER_DUPLICATE', // reminders 中出现重复分钟数
  REMINDER_TOO_MANY: 'REMINDER_TOO_MANY', // reminders 原始条数超过 5 条（与 reminders.js 上限对齐）
  REMINDER_OUT_OF_RANGE: 'REMINDER_OUT_OF_RANGE', // 整数分钟不在 0–10080 范围内
  REMINDER_FIRE_TIME_PAST: 'REMINDER_FIRE_TIME_PAST', // 提醒触发时刻 fireAt = startMs - minutesBefore*60000 不晚于 now
  ALL_DAY_REMINDER_BEFORE_DAY_START: 'ALL_DAY_REMINDER_BEFORE_DAY_START', // 全天日程 minutesBefore > 0
  TIMEZONE_INVALID: 'TIMEZONE_INVALID', // timeZone 不是有效 IANA 时区
  NOW_INVALID: 'NOW_INVALID', // now 不是可表示的合法时间戳 / Date / 时间字符串
  EXISTING_INVALID: 'EXISTING_INVALID', // 补丁校验时 existing 缺失或无法解析
  PATCH_INVALID: 'PATCH_INVALID', // patch 不是对象
});

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;
const OFFSET_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:([Zz])|([+-])(\d{2}):?(\d{2}))$/;

function fail(code, message) {
  return { ok: false, code, message };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function describeValue(value) {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === undefined) return 'undefined';
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

// ECMAScript Date 可表示的最大毫秒（±8.64e15）。超出范围的有限数（如 1e20）不得送进
// new Date(ms).toISOString()（会抛 RangeError），一律作为非法 now / existing 时间拒绝。
const MAX_DATE_MS = 8640000000000000;

function isValidEpochMs(value) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_DATE_MS;
}

// ---------------------------------------------------------------------------
// 民用时间 / Intl 时区换算
// ---------------------------------------------------------------------------

// 用 setUTCFullYear/setUTCHours 构造 UTC 毫秒，避免 Date.UTC 对 0–99 年的 1900 偏移。
function utcOf(year, month, day, hour, minute, second, millisecond) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millisecond);
  return date.getTime();
}

// 严格校验民用日期时间（含闰年/月长），年份限定 1000–9999。
function civilValid(year, month, day, hour, minute, second, millisecond) {
  if (![year, month, day, hour, minute, second, millisecond].every(Number.isInteger)) return false;
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false;
  if (millisecond < 0 || millisecond > 999) return false;
  const time = utcOf(year, month, day, hour, minute, second, millisecond);
  if (!Number.isFinite(time)) return false;
  const date = new Date(time);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
    && date.getUTCHours() === hour
    && date.getUTCMinutes() === minute
    && date.getUTCSeconds() === second
    && date.getUTCMilliseconds() === millisecond;
}

function fractionToMs(fraction) {
  if (!fraction) return 0;
  return Number(fraction.padEnd(3, '0').slice(0, 3));
}

const formatterCache = new Map();

function formatterFor(timeZone) {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function resolveTimeZone(value) {
  if (value === undefined || value === null) return { ok: true, timeZone: DEFAULT_TIME_ZONE };
  if (typeof value !== 'string') return fail(errorCode.TIMEZONE_INVALID, 'timeZone 必须是 IANA 时区名');
  const timeZone = value.trim();
  if (!timeZone) return { ok: true, timeZone: DEFAULT_TIME_ZONE };
  try {
    formatterFor(timeZone);
    return { ok: true, timeZone };
  } catch {
    return fail(errorCode.TIMEZONE_INVALID, '未知时区：' + timeZone);
  }
}

// 某一 UTC 毫秒在 timeZone 的墙上时间（年月日时分秒）。
function wallPartsOf(ms, timeZone) {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const fields = {};
  for (const part of parts) if (part.type !== 'literal') fields[part.type] = part.value;
  return {
    year: Number(fields.year),
    month: Number(fields.month),
    day: Number(fields.day),
    hour: Number(fields.hour),
    minute: Number(fields.minute),
    second: Number(fields.second),
  };
}

// timeZone 在 ms 时刻的偏移（墙上时间 - UTC，毫秒）。
function zoneOffsetAt(ms, timeZone) {
  const wall = wallPartsOf(ms, timeZone);
  const wallAsUtc = utcOf(wall.year, wall.month, wall.day, wall.hour, wall.minute, wall.second, 0);
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

// 把 timeZone 的墙上时间换成 UTC 毫秒。夏令时跳变导致不存在的本地时间返回 null
// （Asia/Shanghai 现代无夏令时；其他 IANA 时区按本地时间是否存在判定）。
function wallToInstant(wall, timeZone) {
  const target = utcOf(wall.year, wall.month, wall.day, wall.hour, wall.minute, wall.second, wall.millisecond);
  if (!Number.isFinite(target)) return null;
  let candidate = target;
  for (let i = 0; i < 4; i += 1) {
    const next = target - zoneOffsetAt(candidate, timeZone);
    if (next === candidate) break;
    candidate = next;
  }
  if (!Number.isFinite(candidate)) return null;
  const actual = wallPartsOf(candidate, timeZone);
  const millisecond = ((candidate % 1000) + 1000) % 1000;
  if (actual.year !== wall.year || actual.month !== wall.month || actual.day !== wall.day
    || actual.hour !== wall.hour || actual.minute !== wall.minute || actual.second !== wall.second
    || millisecond !== wall.millisecond) {
    return null;
  }
  return candidate;
}

// start 是否恰为 timeZone 当地某日 00:00:00.000。
function isLocalDayStart(ms, timeZone) {
  if (((ms % 1000) + 1000) % 1000 !== 0) return false;
  const wall = wallPartsOf(ms, timeZone);
  return wall.hour === 0 && wall.minute === 0 && wall.second === 0;
}

// ---------------------------------------------------------------------------
// 时间解析：只认显式格式，不解析自然语言、不落入 host-local Date.parse
// ---------------------------------------------------------------------------

function parseInstant(value, { label, timeZone }) {
  if (value === undefined || value === null) return fail(errorCode.TIME_MISSING, label + '必填');
  if (typeof value !== 'string') return fail(errorCode.TIME_INVALID, label + '必须是 ISO 时间字符串');
  const raw = value.trim();
  if (!raw) return fail(errorCode.TIME_MISSING, label + '必填');

  let match = DATE_ONLY_RE.exec(raw);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (!civilValid(year, month, day, 0, 0, 0, 0)) return fail(errorCode.TIME_INVALID, label + '日期非法：' + raw);
    const ms = wallToInstant({ year, month, day, hour: 0, minute: 0, second: 0, millisecond: 0 }, timeZone);
    if (ms === null) return fail(errorCode.TIME_INVALID, label + '日期在 ' + timeZone + ' 不存在：' + raw);
    return { ok: true, ms, iso: new Date(ms).toISOString() };
  }

  match = OFFSET_DATE_TIME_RE.exec(raw);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6] || 0);
    const millisecond = fractionToMs(match[7]);
    if (!civilValid(year, month, day, hour, minute, second, millisecond)) {
      return fail(errorCode.TIME_INVALID, label + '时间非法：' + raw);
    }
    let offsetMinutes = 0;
    if (!match[8]) {
      const offsetHour = Number(match[10]);
      const offsetMinute = Number(match[11]);
      if (offsetHour > 23 || offsetMinute > 59) return fail(errorCode.TIME_INVALID, label + '时区偏移非法：' + raw);
      offsetMinutes = (match[9] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
    }
    const ms = utcOf(year, month, day, hour, minute, second, millisecond) - offsetMinutes * 60000;
    if (!Number.isFinite(ms)) return fail(errorCode.TIME_INVALID, label + '时间非法：' + raw);
    return { ok: true, ms, iso: new Date(ms).toISOString() };
  }

  match = LOCAL_DATE_TIME_RE.exec(raw);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6] || 0);
    const millisecond = fractionToMs(match[7]);
    if (!civilValid(year, month, day, hour, minute, second, millisecond)) {
      return fail(errorCode.TIME_INVALID, label + '时间非法：' + raw);
    }
    const ms = wallToInstant({ year, month, day, hour, minute, second, millisecond }, timeZone);
    if (ms === null) return fail(errorCode.TIME_INVALID, label + '本地时间不存在：' + raw);
    return { ok: true, ms, iso: new Date(ms).toISOString() };
  }

  return fail(errorCode.TIME_INVALID, label + '不是合法时间：' + raw);
}

function resolveNow(value, timeZone) {
  if (value === undefined || value === null) return { ok: true, ms: Date.now() };
  if (typeof value === 'number') {
    return isValidEpochMs(value)
      ? { ok: true, ms: value }
      : fail(errorCode.NOW_INVALID, 'now 必须是可表示的有限毫秒时间戳（|ms| <= 8.64e15）');
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return isValidEpochMs(ms) ? { ok: true, ms } : fail(errorCode.NOW_INVALID, 'now 不是合法 Date');
  }
  if (typeof value === 'string') {
    const parsed = parseInstant(value, { label: 'now', timeZone });
    return parsed.ok ? { ok: true, ms: parsed.ms } : fail(errorCode.NOW_INVALID, 'now 不是合法时间：' + value);
  }
  return fail(errorCode.NOW_INVALID, 'now 必须是毫秒时间戳、Date 或 ISO 时间字符串');
}

// 对外 now 解析助手（供 kernel 统一时间口径）：成功 {ok:true, ms, iso}；失败 {ok:false, code:'NOW_INVALID', message}。
// 与 validateNewSchedule/validateSchedulePatch 内部的 now 解析完全同一实现：显式偏移 / 按 timeZone 的无偏移
// 本地日期时间 / 纯日期；2027-02-30 这类非法日期不滚动（→ NOW_INVALID）；巨大有限数（如 1e20）→ NOW_INVALID，
// 绝不抛 RangeError。now 省略/null → Date.now()（需要可复现请显式传 now）。字符串无偏移时按 timeZone 解析，
// 与宿主 TZ 无关；timeZone 本身非法 → {ok:false, code:'TIMEZONE_INVALID', message}（便于调用方区分）。
export function resolveNowInstant(now, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const tz = resolveTimeZone(opts.timeZone);
  if (!tz.ok) return tz;
  const resolved = resolveNow(now, tz.timeZone);
  if (!resolved.ok) return resolved;
  return { ok: true, ms: resolved.ms, iso: new Date(resolved.ms).toISOString() };
}

// ---------------------------------------------------------------------------
// 提醒偏移
// ---------------------------------------------------------------------------

// 校验 reminders：整数分钟、0 <= N <= 10080、最多 5 条、不重复（0 = 准点）；成功返回升序新数组（不改入参）。
// 上限与 calendar/reminders.js 对齐（REMINDER_MAX_COUNT=5、REMINDER_MAX_MINUTES=10080）。
// 判定顺序：allDay 类型 → 数组类型（REMINDER_INVALID）→ 原始条数 >5（REMINDER_TOO_MANY）→ 逐项按原顺序：
//   非 number / 非安全整数 → REMINDER_INVALID；整数 <0 或 >10080 → REMINDER_OUT_OF_RANGE；
//   重复 → REMINDER_DUPLICATE → 排序 → allDay===true 且存在 >0 → ALL_DAY_REMINDER_BEFORE_DAY_START。
// 注意：只接受 number（eventView / normalizeReminders 归一后的 minutes 数组）；{minutesBefore} 对象属于
// 旧入参归一层 normalizeReminders 的职责，这里不重复兼容（raw 对象请先 normalizeReminders 再交本契约）。
export function validateReminderOffsets(input) {
  const body = isPlainObject(input) ? input : {};
  const { allDay, reminders } = body;
  if (allDay !== undefined && allDay !== null && typeof allDay !== 'boolean') {
    return fail(errorCode.ALL_DAY_INVALID, 'allDay 必须是布尔值');
  }
  let list;
  if (reminders === undefined || reminders === null) list = [];
  else if (!Array.isArray(reminders)) return fail(errorCode.REMINDER_INVALID, 'reminders 必须是分钟数数组');
  else list = reminders;

  if (list.length > REMINDER_MAX_COUNT) {
    return fail(errorCode.REMINDER_TOO_MANY, 'reminders 最多 ' + REMINDER_MAX_COUNT + ' 条：收到 ' + list.length + ' 条');
  }
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item)) {
      return fail(errorCode.REMINDER_INVALID, '提醒分钟数必须是整数：' + describeValue(item));
    }
    if (item < 0 || item > REMINDER_MAX_MINUTES) {
      return fail(errorCode.REMINDER_OUT_OF_RANGE, '提醒分钟数必须在 0–' + REMINDER_MAX_MINUTES + ' 之间：' + item);
    }
    if (seen.has(item)) return fail(errorCode.REMINDER_DUPLICATE, '提醒分钟数不能重复：' + item);
    seen.add(item);
    out.push(item === 0 ? 0 : item);
  }
  out.sort((a, b) => a - b);
  if (allDay === true) {
    const positive = out.find((minutes) => minutes > 0);
    if (positive !== undefined) {
      return fail(errorCode.ALL_DAY_REMINDER_BEFORE_DAY_START,
        '全天日程只能使用 0 分钟提醒；提前 ' + positive + ' 分钟会落到前一天');
    }
  }
  return { ok: true, reminders: out };
}

// 纯计算：单条提醒的触发时刻 fireAt = startMs - minutesBefore * 60000（0 = 准点）。
// 调用方保证已校验的 startMs（可表示毫秒）与非负整数分钟；非法输入返回 NaN（不抛错）。
export function reminderFireAtMs(startMs, minutesBefore) {
  if (!isValidEpochMs(startMs) || !Number.isSafeInteger(minutesBefore) || minutesBefore < 0) return NaN;
  return startMs - minutesBefore * 60000;
}

function computeReminderFireAts(startMs, reminders) {
  return reminders.map((minutesBefore) => {
    const fireAt = startMs - minutesBefore * 60000;
    return {
      minutesBefore,
      fireAt,
      fireAtIso: isValidEpochMs(fireAt) ? new Date(fireAt).toISOString() : null,
    };
  });
}

function fireTimePastMessage(worst, missedCount, nowMs) {
  return '提醒触发时刻必须晚于当前时间：提前 ' + worst.minutesBefore + ' 分钟将在 '
    + (worst.fireAtIso === null ? String(worst.fireAt) : worst.fireAtIso)
    + ' 触发，已不晚于 now ' + new Date(nowMs).toISOString()
    + (missedCount > 1 ? '（共 ' + missedCount + ' 条提醒已过点）' : '');
}

// 内部统一 fireAt 校验：reminders 为空 → 无触发时刻 → 通过；任一 fireAt <= nowMs → REMINDER_FIRE_TIME_PAST。
// 取最早过点的触发时刻写入 message（含 minutesBefore / fireAt ISO / now ISO），便于回执解释具体原因。
function fireTimeFailure(startMs, reminders, nowMs) {
  if (reminders.length === 0) return null;
  const fireAts = computeReminderFireAts(startMs, reminders);
  const missed = fireAts.filter((item) => item.fireAt <= nowMs).sort((a, b) => a.fireAt - b.fireAt);
  if (missed.length === 0) return null;
  return fail(errorCode.REMINDER_FIRE_TIME_PAST, fireTimePastMessage(missed[0], missed.length, nowMs));
}

// 提醒触发时刻校验/计算助手：对 reminders 每个 minutesBefore 算出 fireAt = startMs - minutesBefore*60000，
// 并校验每个 fireAt 都严格晚于 now（fireAt <= now → REMINDER_FIRE_TIME_PAST）。
// 入参：{ startMs | start, reminders, now, timeZone='Asia/Shanghai', allDay?, allowPast? }
//   · startMs：毫秒数或 Date（优先）；否则 start 接受与 validateNewSchedule 相同的时间字符串（按 timeZone 解析）；
//   · reminders：必须已归一的 number[]（本助手同样校验条数/范围/重复/全天语义）；
//   · now：省略 → Date.now()；支持毫秒数 / Date / 时间字符串（同 resolveNowInstant）；
//   · allowPast:true（或 allowPastFireTimes:true）：只跳过 fireAt<=now 检查，仍计算并返回 fireAts；
//   · 本助手不判断 start 是否过去（由 validateNewSchedule / validateSchedulePatch 负责）。
// 成功：{ok:true, fireAts:[{minutesBefore, fireAt, fireAtIso}]}（按 minutesBefore 升序，与 reminders 升序一致）。
// 失败：{ok:false, code, message}。
export function validateReminderFireTimes(input = {}) {
  const body = isPlainObject(input) ? input : {};
  const tz = resolveTimeZone(body.timeZone);
  if (!tz.ok) return tz;
  let startMs;
  if (body.startMs !== undefined && body.startMs !== null) {
    const rawStartMs = body.startMs instanceof Date ? body.startMs.getTime() : body.startMs;
    if (!isValidEpochMs(rawStartMs)) return fail(errorCode.TIME_INVALID, 'startMs 必须是可表示的毫秒时间戳（|ms| <= 8.64e15）');
    startMs = rawStartMs;
  } else {
    const start = parseInstant(body.start, { label: 'start', timeZone: tz.timeZone });
    if (!start.ok) return start;
    startMs = start.ms;
  }
  const now = resolveNow(body.now, tz.timeZone);
  if (!now.ok) return now;
  const offsets = validateReminderOffsets({ allDay: body.allDay, reminders: body.reminders });
  if (!offsets.ok) return offsets;
  const fireAts = computeReminderFireAts(startMs, offsets.reminders);
  const allowPast = body.allowPast === true || body.allowPastFireTimes === true;
  if (!allowPast) {
    const missed = fireAts.filter((item) => item.fireAt <= now.ms).sort((a, b) => a.fireAt - b.fireAt);
    if (missed.length > 0) return fail(errorCode.REMINDER_FIRE_TIME_PAST, fireTimePastMessage(missed[0], missed.length, now.ms));
  }
  return { ok: true, fireAts };
}

// ---------------------------------------------------------------------------
// 新建日程
// ---------------------------------------------------------------------------

// 成功：{ok:true, startIso, endIso (未给 end 时为 null), allDay, reminders (升序), startMs}。
// 失败：{ok:false, code, message}。
// 校验顺序：时区 → start(缺失/格式) → now → start 必须严格晚于 now（start <= now → TIME_IN_PAST）→ end(格式/end>=start)
//   → allDay 类型/全天当地 00:00 → reminders 条数/范围/重复/全天语义 → 提醒触发时刻（每个 fireAt 必须 > now；
//   任一 fireAt <= now → REMINDER_FIRE_TIME_PAST）。reminders 为空时没有触发时刻，不做 fireAt 判断。
// 可选 allowPast:true / allowPastFireTimes:true 仅跳过 fireAt 检查（start <= now 仍拒绝）；默认严格。
export function validateNewSchedule(input = {}) {
  const body = isPlainObject(input) ? input : {};
  const tz = resolveTimeZone(body.timeZone);
  if (!tz.ok) return tz;

  const start = parseInstant(body.start, { label: 'start', timeZone: tz.timeZone });
  if (!start.ok) return start;

  const now = resolveNow(body.now, tz.timeZone);
  if (!now.ok) return now;
  if (start.ms <= now.ms) return fail(errorCode.TIME_IN_PAST, 'start 必须晚于当前时间');

  let endMs = null;
  if (body.end !== undefined && body.end !== null) {
    const end = parseInstant(body.end, { label: 'end', timeZone: tz.timeZone });
    if (!end.ok) {
      return end.code === errorCode.TIME_MISSING ? fail(errorCode.TIME_INVALID, 'end 不是合法时间') : end;
    }
    if (end.ms < start.ms) return fail(errorCode.END_BEFORE_START, 'end 不得早于 start');
    endMs = end.ms;
  }

  let allDay = false;
  if (body.allDay !== undefined && body.allDay !== null) {
    if (typeof body.allDay !== 'boolean') return fail(errorCode.ALL_DAY_INVALID, 'allDay 必须是布尔值');
    allDay = body.allDay;
  }
  if (allDay && !isLocalDayStart(start.ms, tz.timeZone)) {
    return fail(errorCode.ALL_DAY_TIME_INVALID, '全天日程的 start 必须是 ' + tz.timeZone + ' 当地 00:00');
  }

  const reminders = validateReminderOffsets({ allDay, reminders: body.reminders });
  if (!reminders.ok) return reminders;

  const allowPast = body.allowPast === true || body.allowPastFireTimes === true;
  if (!allowPast) {
    const fireFailure = fireTimeFailure(start.ms, reminders.reminders, now.ms);
    if (fireFailure) return fireFailure;
  }

  return {
    ok: true,
    startIso: start.iso,
    endIso: endMs === null ? null : new Date(endMs).toISOString(),
    allDay,
    reminders: reminders.reminders,
    startMs: start.ms,
  };
}

// ---------------------------------------------------------------------------
// 局部更新（校验）
// ---------------------------------------------------------------------------

// existing 读取：优先 eventView 形状（start/end ISO、allDay 布尔、reminders 数字数组）；
// 也容忍 startMs/endMs 数字与数据库行形状（start_at/end_at/all_day/reminders_json）。
function resolveExisting(existing, timeZone) {
  if (!isPlainObject(existing)) return fail(errorCode.EXISTING_INVALID, 'existing 必须是已存在的事件对象');

  let startMs;
  if (existing.startMs !== undefined && existing.startMs !== null) {
    if (!isValidEpochMs(existing.startMs)) return fail(errorCode.EXISTING_INVALID, 'existing.startMs 不是可表示的毫秒时间戳');
    startMs = existing.startMs;
  } else {
    const rawStart = existing.start !== undefined ? existing.start : existing.start_at;
    const parsed = parseInstant(rawStart, { label: 'existing.start', timeZone });
    if (!parsed.ok) return fail(errorCode.EXISTING_INVALID, 'existing.start 缺失或无法解析');
    startMs = parsed.ms;
  }

  let endMs = null;
  if (existing.endMs !== undefined && existing.endMs !== null) {
    if (!isValidEpochMs(existing.endMs)) return fail(errorCode.EXISTING_INVALID, 'existing.endMs 不是可表示的毫秒时间戳');
    endMs = existing.endMs;
  } else {
    const rawEnd = existing.end !== undefined ? existing.end : existing.end_at;
    if (rawEnd !== undefined && rawEnd !== null && rawEnd !== '') {
      const parsed = parseInstant(rawEnd, { label: 'existing.end', timeZone });
      if (!parsed.ok) return fail(errorCode.EXISTING_INVALID, 'existing.end 无法解析');
      endMs = parsed.ms;
    }
  }
  const allDay = existing.allDay !== undefined
    ? existing.allDay === true
    : (existing.all_day === 1 || existing.all_day === true);

  let reminders = [];
  let rawReminders;
  if (Array.isArray(existing.reminders)) rawReminders = existing.reminders;
  else if (typeof existing.reminders_json === 'string') {
    try {
      const parsed = JSON.parse(existing.reminders_json);
      if (Array.isArray(parsed)) rawReminders = parsed;
    } catch { rawReminders = undefined; }
  }
  if (Array.isArray(rawReminders)) {
    reminders = rawReminders
      .filter((minutes) => typeof minutes === 'number' && Number.isSafeInteger(minutes) && minutes >= 0)
      .map((minutes) => (minutes === 0 ? 0 : minutes))
      .sort((a, b) => a - b);
  }

  return { ok: true, startMs, endMs, allDay, reminders };
}

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// 成功：{ok:true, patch, startIso, endIso, allDay, reminders, startMs}。
//   · patch = 归一后的「仅提供且非 undefined」的字段（start/end 转 UTC ISO 并附 startMs/endMs，end:null 表示清空，
//     allDay 转布尔，reminders 升序数组；title/location/repeat 等其余字段原样透传，不在本契约校验范围）。
//   · startIso/endIso/allDay/reminders/startMs = 合并 existing 后的最终状态，便于回执与二次校验。
// 规则：
//   · 只有 patch 显式包含 start 时才做时间过去检查：新 start <= now → TIME_IN_PAST（start 必须严格晚于 now）；
//     仅改 title/location/repeat/end（或清空 reminders:[]）的过期事件允许，不重验旧 start。
//   · end 不得早于最终 start（只在 patch 触及 start 或 end 时校验；end:null 清空后不比较）。
//   · allDay 为真且 patch 触及 start 或 allDay 时，最终 start 必须是 timeZone 当地 00:00:00.000。
//   · reminders 在 patch 提供时按最终 allDay 校验；把 allDay 切为 true（即使未提供 reminders）也要保证
//     existing 的提醒在最终状态下合法（>0 分钟会被拒绝）。
//   · 提醒触发时刻：patch 触及 start / reminders / allDay 任一（hasStart || hasReminders || hasAllDay）时，
//     按合并最终态对每条提醒校验 fireAt = finalStartMs - minutesBefore*60000，必须严格 > now；否则
//     REMINDER_FIRE_TIME_PAST（取最早过点那条写入 message）。最终 reminders 为空 → 无 fireAt → 通过。
//     allowPast:true / allowPastFireTimes:true 仅跳过本条 fireAt 检查（start <= now 仍 TIME_IN_PAST）。
//     只改 title/location/repeat/end 不触发 fireAt 校验。
export function validateSchedulePatch(input = {}) {
  const body = isPlainObject(input) ? input : {};
  const patch = body.patch;
  if (!isPlainObject(patch)) return fail(errorCode.PATCH_INVALID, 'patch 必须是对象');

  const tz = resolveTimeZone(body.timeZone);
  if (!tz.ok) return tz;
  const now = resolveNow(body.now, tz.timeZone);
  if (!now.ok) return now;
  const existing = resolveExisting(body.existing, tz.timeZone);
  if (!existing.ok) return existing;

  const hasStart = hasOwn(patch, 'start') && patch.start !== undefined;
  const hasEnd = hasOwn(patch, 'end') && patch.end !== undefined;
  const hasAllDay = hasOwn(patch, 'allDay') && patch.allDay !== undefined;
  const hasReminders = hasOwn(patch, 'reminders') && patch.reminders !== undefined;

  const normalized = {};
  for (const key of Object.keys(patch)) if (patch[key] !== undefined) normalized[key] = patch[key];

  let startMs = existing.startMs;
  if (hasStart) {
    const start = parseInstant(patch.start, { label: 'start', timeZone: tz.timeZone });
    if (!start.ok) return start;
    if (start.ms <= now.ms) return fail(errorCode.TIME_IN_PAST, 'start 必须晚于当前时间');
    startMs = start.ms;
    normalized.start = start.iso;
    normalized.startMs = start.ms;
  }

  let endMs = existing.endMs;
  if (hasEnd) {
    if (patch.end === null) {
      endMs = null;
      normalized.end = null;
      normalized.endMs = null;
    } else {
      const end = parseInstant(patch.end, { label: 'end', timeZone: tz.timeZone });
      if (!end.ok) {
        return end.code === errorCode.TIME_MISSING ? fail(errorCode.TIME_INVALID, 'end 不是合法时间') : end;
      }
      endMs = end.ms;
      normalized.end = end.iso;
      normalized.endMs = end.ms;
    }
  }
  if ((hasStart || hasEnd) && endMs !== null && endMs < startMs) {
    return fail(errorCode.END_BEFORE_START, 'end 不得早于 start');
  }

  let allDay = existing.allDay;
  if (hasAllDay) {
    if (typeof patch.allDay !== 'boolean') return fail(errorCode.ALL_DAY_INVALID, 'allDay 必须是布尔值');
    allDay = patch.allDay;
    normalized.allDay = allDay;
  }
  if (allDay && (hasStart || hasAllDay) && !isLocalDayStart(startMs, tz.timeZone)) {
    return fail(errorCode.ALL_DAY_TIME_INVALID, '全天日程的 start 必须是 ' + tz.timeZone + ' 当地 00:00');
  }

  let reminders = existing.reminders;
  if (hasReminders) {
    const checked = validateReminderOffsets({ allDay, reminders: patch.reminders });
    if (!checked.ok) return checked;
    reminders = checked.reminders;
    normalized.reminders = checked.reminders;
  } else if (hasAllDay && allDay) {
    const checked = validateReminderOffsets({ allDay: true, reminders });
    if (!checked.ok) return checked;
  }

  const allowPast = body.allowPast === true || body.allowPastFireTimes === true;
  if ((hasStart || hasReminders || hasAllDay) && !allowPast) {
    const fireFailure = fireTimeFailure(startMs, reminders, now.ms);
    if (fireFailure) return fireFailure;
  }

  return {
    ok: true,
    patch: normalized,
    startIso: new Date(startMs).toISOString(),
    endIso: endMs === null ? null : new Date(endMs).toISOString(),
    allDay,
    reminders: reminders.slice(),
    startMs,
  };
}

export default Object.freeze({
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
});
