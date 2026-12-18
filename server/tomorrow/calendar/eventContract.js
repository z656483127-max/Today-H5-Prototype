// 日程实体契约（P0 日程/日历，2026-12-12）：入参归一/校验 + 响应视图 + 时间冲突判定。
// 纯函数、零 IO，被 L3 存储（落库映射）与 L4 应用（CRUD/range）共用，归 shared-contract。
// 字段对齐 Today 日程实体：id/title/start/end/allDay/location/repeat/reminders[]。
// 时间口径：带时区的 ISO 原样解析；不带时区的日期/时间按东八区（与 rrule/businessDay 同口径）。
// Phase 1.5B 时区持久化：事件带 timeZone（有效 IANA 时区，缺省 Asia/Shanghai）。显式传 timeZone 时，
//   normalizeEventInput / normalizeEventPatch 的无偏移日期/时间与全天当地 00:00 判定按该时区（经 timeContract.resolveNowInstant，
//   不依赖宿主时区）；不传时保持旧 Shanghai 解析路径（旧 UI 零回归）。eventView 对旧行/缺列/NULL/非法值回落默认。
import { parseRRule, dayKeyOf, SHANGHAI_OFFSET_MS } from './rrule.js';
import { normalizeReminders } from './reminders.js';
import { resolveNowInstant } from './timeContract.js';

export const EVENT_TITLE_MAX = 200;
export const EVENT_LOCATION_MAX = 120;
export const EVENT_LIST_LIMIT = 500;
export const EVENT_CONFLICT_LIMIT = 20;
export const EVENT_DEFAULT_TIME_ZONE = 'Asia/Shanghai';
// R7.1 P0-1：允许调用方/工具写入真实来源锚点（可空；无则 null；coverage 只验证同 owner 可解析引用，裸标签不算来源）。
export const EVENT_INPUT_KEYS = Object.freeze(['title', 'start', 'startAt', 'end', 'endAt', 'allDay', 'timeZone', 'location', 'repeat', 'reminders',
  'sourceKind', 'sourceBasis', 'sourceConversationId', 'sourceMessageId', 'sourceTurnId', 'taskId', 'projectId', 'eventId']);
export const EVENT_PATCH_KEYS = Object.freeze(['title', 'start', 'startAt', 'end', 'endAt', 'allDay', 'timeZone', 'location', 'repeat', 'reminders']);

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const NAIVE_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

function shanghaiWallMs(y, m, d, h = 0, mi = 0, s = 0) {
  return Date.UTC(y, m - 1, d, h, mi, s) - SHANGHAI_OFFSET_MS;
}

// 解析一个时间入参 → {ok, ms, iso}。iso 统一为 UTC（Z）便于存储/比较；dayKey 按东八区。
export function parseEventInstant(value, { label = '时间', endOfDay = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) return { ok: false, message: label + '必须是 ISO 时间字符串' };
  const raw = value.trim();
  let ms = NaN;
  const date = DATE_ONLY.exec(raw);
  if (date) {
    const y = Number(date[1]), m = Number(date[2]), d = Number(date[3]);
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
      return { ok: false, message: label + '日期非法：' + raw };
    }
    ms = shanghaiWallMs(y, m, d) + (endOfDay ? 864e5 - 1 : 0);
  } else {
    const naive = NAIVE_DATE_TIME.exec(raw);
    if (naive) {
      const y = Number(naive[1]), m = Number(naive[2]), d = Number(naive[3]);
      const h = Number(naive[4]), mi = Number(naive[5]), s = Number(naive[6] || 0);
      if (h > 23 || mi > 59 || s > 59) return { ok: false, message: label + '时间非法：' + raw };
      ms = shanghaiWallMs(y, m, d, h, mi, s);
    } else {
      ms = Date.parse(raw);
    }
  }
  if (!Number.isFinite(ms)) return { ok: false, message: label + '不是合法时间：' + raw };
  return { ok: true, ms, iso: new Date(ms).toISOString() };
}

// ---------------------------------------------------------------------------
// Phase 1.5B：事件时区（IANA）校验 / 解析助手（纯函数）
// ---------------------------------------------------------------------------

const ianaValidityCache = new Map();
const zoneMidnightFormatters = new Map();

function isValidIanaTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return false;
  if (ianaValidityCache.has(timeZone)) return ianaValidityCache.get(timeZone);
  let valid = false;
  try {
    // 仅用于校验 IANA 名称是否可被 Intl 识别（不参与本机时区推断）。
    new Intl.DateTimeFormat('en-US', { timeZone });
    valid = true;
  } catch {
    valid = false;
  }
  ianaValidityCache.set(timeZone, valid);
  return valid;
}

// 校验请求里的 timeZone：undefined / null / 空白 → {ok:true, explicit:false, timeZone:默认}；
// 非字符串 / 空字符串以外的非法 IANA → {ok:false, message}；合法字符串（trim 后）→ {ok:true, explicit:true, timeZone}。
export function normalizeEventTimeZone(value) {
  if (value === undefined || value === null) return { ok: true, explicit: false, timeZone: EVENT_DEFAULT_TIME_ZONE };
  if (typeof value !== 'string') return { ok: false, message: 'timeZone 必须是有效的 IANA 时区' };
  const timeZone = value.trim();
  if (!timeZone) return { ok: true, explicit: false, timeZone: EVENT_DEFAULT_TIME_ZONE };
  if (!isValidIanaTimeZone(timeZone)) return { ok: false, message: 'timeZone 必须是有效的 IANA 时区：' + timeZone };
  return { ok: true, explicit: true, timeZone };
}

// 存储值 → 事件时区：旧行缺列（undefined）/ NULL / 空串 / 非法字符串一律回落默认 Asia/Shanghai。
export function eventTimeZoneOf(value) {
  if (typeof value !== 'string') return EVENT_DEFAULT_TIME_ZONE;
  const timeZone = value.trim();
  return timeZone && isValidIanaTimeZone(timeZone) ? timeZone : EVENT_DEFAULT_TIME_ZONE;
}

// 某 UTC 毫秒在 timeZone 是否恰为当地 00:00:00.000（显式 timeZone 写入路径的全天一致性校验用）。
export function isLocalMidnightInZone(ms, timeZone = EVENT_DEFAULT_TIME_ZONE) {
  if (!Number.isFinite(ms) || ((ms % 1000) + 1000) % 1000 !== 0) return false;
  const zone = eventTimeZoneOf(timeZone);
  let formatter = zoneMidnightFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, calendar: 'gregory', numberingSystem: 'latn',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    zoneMidnightFormatters.set(zone, formatter);
  }
  const parts = {};
  for (const part of formatter.formatToParts(new Date(ms))) if (part.type !== 'literal') parts[part.type] = part.value;
  return parts.hour === '00' && parts.minute === '00' && parts.second === '00';
}

// 显式 timeZone 的入参解析：交给 timeContract.resolveNowInstant（严格 ISO/本地日期时间/纯日期；非法日期不滚动、
// 斜杠/自然语言拒绝；无偏移按 timeZone，不依赖宿主时区）。仅接受字符串，错误形状与 parseEventInstant 对齐。
function parseEventInstantZoned(value, { label, timeZone }) {
  if (typeof value !== 'string' || !value.trim()) return { ok: false, message: label + '必须是 ISO 时间字符串' };
  const parsed = resolveNowInstant(value, { timeZone });
  if (!parsed.ok) return { ok: false, message: label + '不是合法时间：' + value.trim() };
  return { ok: true, ms: parsed.ms, iso: parsed.iso };
}

// Phase 1.5B 收窄（task-59）：rrule 展开 / dayKey / range 仍以 Asia/Shanghai 为日历口径，不支持完整多时区重复
// （跨 DST 会错时）。因此非默认 timeZone 只允许非重复事件：timeZone 非 Asia/Shanghai 且 repeat 非空 → 拒绝。
// create 在 normalizeEventInput 拒绝；patch 自身同时给出两者时在 normalizeEventPatch 拒绝；仅给其中一项时由
// scheduleEvents.updateEventFor / calendarKernel 以合并 existing 后的最终态拒绝（含旧脏数据冻结策略）。
function recurrenceUnsupported(timeZone, repeatRule) {
  return {
    ok: false,
    code: 'TIMEZONE_RECURRENCE_UNSUPPORTED',
    message: '非默认时区仅支持非重复日程：timeZone=' + timeZone + ' 不支持 repeat=' + repeatRule
      + '；range/dayKey/重复展开以 Asia/Shanghai 为日历口径，请改用 Asia/Shanghai 或清空 repeat',
  };
}

function normalizeText(value, { max, label, required = false }) {
  if (value === undefined) return required ? { ok: false, message: label + '必填' } : { ok: true, value: undefined };
  if (value === null) return required ? { ok: false, message: label + '必填' } : { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, message: label + '必须是字符串' };
  const text = value.trim();
  if (!text) return required ? { ok: false, message: label + '必填' } : { ok: true, value: null };
  if (text.length > max) return { ok: false, message: label + '不能超过 ' + max + ' 字' };
  return { ok: true, value: text };
}

function checkObjectInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, message: '请求体必须是 JSON 对象' };
  return { ok: true };
}

function unknownKeys(body, allowed) {
  return Object.keys(body).filter((key) => !allowed.includes(key));
}

// 可选 end 的「空」口径（create 契约）：缺省 / null / 纯空白串都表示「不设结束时间」，不是非法时间。
// 显式给了非空值（包括非字符串、格式非法、早于 start）仍走 parseTime / 大小比较拒绝，不放宽任何非法值。
// 注意：执行内核仍先由 timeContract.validateNewSchedule 裁决原始入参（它对空串的严格口径不受这里影响）；
//       规则链/工具链在无 end 时不带该键，这里同时兜住 HTTP/Gateway 传 end:null 的历史请求形状。
function isAbsentEnd(value) {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim());
}

// 新建：title/start 必填；end/allDay/timeZone/location/repeat/reminders 可选。
// timeZone 缺省 → 'Asia/Shanghai'；显式提供（合法 IANA）时：无偏移 start/end 按该时区解析，allDay 校验当地 00:00。
export function normalizeEventInput(body) {
  const shape = checkObjectInput(body);
  if (!shape.ok) return shape;
  const unknown = unknownKeys(body, EVENT_INPUT_KEYS);
  if (unknown.length) return { ok: false, message: '不支持的字段：' + unknown.join(',') };
  const timeZoneResult = normalizeEventTimeZone(body.timeZone);
  if (!timeZoneResult.ok) return timeZoneResult;
  const timeZone = timeZoneResult.timeZone;
  const parseTime = (raw, opts) => (timeZoneResult.explicit
    ? parseEventInstantZoned(raw, { ...opts, timeZone })
    : parseEventInstant(raw, opts));
  const startRaw = body.start !== undefined ? body.start : body.startAt;
  if (startRaw === undefined) return { ok: false, message: 'start 必填' };
  const title = normalizeText(body.title, { max: EVENT_TITLE_MAX, label: 'title', required: true });
  if (!title.ok) return title;
  const start = parseTime(startRaw, { label: 'start' });
  if (!start.ok) return start;
  // end 可选：显式 null / 空串按「未提供」处理；只有真正的非法值才拒。
  // 别名优先级：end 非空用 end；end 缺省/为空再回落到 endAt（任一个显式非法非空值都会进入 parseTime 被拒）。
  const endRaw = isAbsentEnd(body.end) ? body.endAt : body.end;
  const endProvided = !isAbsentEnd(endRaw);
  let end = { ok: true, ms: null, iso: null };
  if (endProvided) {
    end = parseTime(endRaw, { label: 'end' });
    if (!end.ok) return end;
    if (end.ms < start.ms) return { ok: false, message: 'end 不得早于 start' };
  }
  if (body.allDay !== undefined && body.allDay !== null && typeof body.allDay !== 'boolean') {
    return { ok: false, message: 'allDay 必须是布尔值' };
  }
  // 显式 timeZone 的新路径：全天 start 必须是该时区当地 00:00:00.000（不传 timeZone 的旧路径保持历史宽松语义）。
  if (timeZoneResult.explicit && body.allDay === true && !isLocalMidnightInZone(start.ms, timeZone)) {
    return { ok: false, message: '全天日程的 start 必须是 ' + timeZone + ' 当地 00:00' };
  }
  const location = normalizeText(body.location, { max: EVENT_LOCATION_MAX, label: 'location' });
  if (!location.ok) return location;
  const repeat = parseRRule(body.repeat);
  if (!repeat.ok) return { ok: false, message: repeat.message };
  // 非默认时区 + 重复（输入同时给出最终 timeZone 与 repeat）→ 拒绝（上海/缺省时区重复不受影响）。
  if (timeZone !== EVENT_DEFAULT_TIME_ZONE && repeat.rule) return recurrenceUnsupported(timeZone, repeat.rule.canonical);
  const reminders = normalizeReminders(body.reminders);
  if (!reminders.ok) return { ok: false, message: reminders.message };
  return {
    ok: true,
    value: {
      title: title.value,
      start: start.iso,
      startMs: start.ms,
      end: endProvided ? end.iso : null,
      endMs: endProvided ? end.ms : null,
      allDay: body.allDay === true,
      timeZone,
      location: location.value === undefined ? null : location.value,
      repeat: repeat.rule ? repeat.rule.canonical : null,
      reminders: reminders.reminders,
      sourceKind: typeof body.sourceKind === 'string' ? body.sourceKind.trim().slice(0, 40) || null : null,
      sourceBasis: typeof body.sourceBasis === 'string' ? body.sourceBasis.trim().slice(0, 60) || null : null,
      sourceConversationId: typeof body.sourceConversationId === 'string' ? body.sourceConversationId.trim().slice(0, 200) || null : null,
      sourceMessageId: typeof body.sourceMessageId === 'string' ? body.sourceMessageId.trim().slice(0, 200) || null : null,
      sourceTurnId: typeof body.sourceTurnId === 'string' ? body.sourceTurnId.trim().slice(0, 200) || null : null,
      taskId: typeof body.taskId === 'string' ? body.taskId.trim().slice(0, 200) || null : null,
      projectId: typeof body.projectId === 'string' ? body.projectId.trim().slice(0, 200) || null : null,
      eventId: typeof body.eventId === 'string' ? body.eventId.trim().slice(0, 200) || null : null,
    },
  };
}

// 局部更新：只接受给定字段；空对象 = 400（没有要改的）。
export function normalizeEventPatch(body) {
  const shape = checkObjectInput(body);
  if (!shape.ok) return shape;
  const unknown = unknownKeys(body, EVENT_PATCH_KEYS);
  if (unknown.length) return { ok: false, message: '不支持的字段：' + unknown.join(',') };
  const keys = Object.keys(body);
  if (!keys.length) return { ok: false, message: '没有要更新的字段' };
  const timeZoneResult = normalizeEventTimeZone(body.timeZone);
  if (!timeZoneResult.ok) return timeZoneResult;
  if (body.timeZone !== undefined && !timeZoneResult.explicit) return { ok: false, message: 'timeZone 必须是有效的 IANA 时区' };
  const timeZone = timeZoneResult.timeZone;
  const parseTime = (raw, opts) => (timeZoneResult.explicit
    ? parseEventInstantZoned(raw, { ...opts, timeZone })
    : parseEventInstant(raw, opts));
  const patch = {};
  if (body.timeZone !== undefined) patch.timeZone = timeZone;
  if (body.title !== undefined) {
    const title = normalizeText(body.title, { max: EVENT_TITLE_MAX, label: 'title', required: true });
    if (!title.ok) return title;
    patch.title = title.value;
  }
  if (body.start !== undefined || body.startAt !== undefined) {
    const start = parseTime(body.start !== undefined ? body.start : body.startAt, { label: 'start' });
    if (!start.ok) return start;
    patch.start = start.iso;
    patch.startMs = start.ms;
  }
  if (body.end !== undefined || body.endAt !== undefined) {
    if (body.end === null || body.endAt === null) { patch.end = null; patch.endMs = null; }
    else {
      const end = parseTime(body.end !== undefined ? body.end : body.endAt, { label: 'end' });
      if (!end.ok) return end;
      patch.end = end.iso;
      patch.endMs = end.ms;
    }
  }
  if (body.allDay !== undefined) {
    if (typeof body.allDay !== 'boolean') return { ok: false, message: 'allDay 必须是布尔值' };
    patch.allDay = body.allDay;
  }
  if (body.location !== undefined) {
    const location = normalizeText(body.location, { max: EVENT_LOCATION_MAX, label: 'location' });
    if (!location.ok) return location;
    patch.location = location.value;
  }
  if (body.repeat !== undefined) {
    const repeat = parseRRule(body.repeat);
    if (!repeat.ok) return { ok: false, message: repeat.message };
    patch.repeat = repeat.rule ? repeat.rule.canonical : null;
  }
  // patch 自身同时给出非默认 timeZone 与非空 repeat → 直接拒绝；只给一侧时由调用方按合并最终态校验。
  if (timeZoneResult.explicit && timeZone !== EVENT_DEFAULT_TIME_ZONE && patch.repeat) return recurrenceUnsupported(timeZone, patch.repeat);
  if (body.reminders !== undefined) {
    const reminders = normalizeReminders(body.reminders);
    if (!reminders.ok) return { ok: false, message: reminders.message };
    patch.reminders = reminders.reminders;
  }
  // 显式 timeZone 的 patch：若同时给出 start 且明确 allDay=true，则校验新 start 是该时区当地 00:00
  // （仅改 start 而 allDay 沿用 existing 的情况由 scheduleEvents.updateEventFor 以合并最终态校验）。
  if (timeZoneResult.explicit && patch.startMs !== undefined && body.allDay === true && !isLocalMidnightInZone(patch.startMs, timeZone)) {
    return { ok: false, message: '全天日程的 start 必须是 ' + timeZone + ' 当地 00:00' };
  }
  return { ok: true, patch };
}

// 存储行 → 对外事件视图（id/title/start/end/allDay/location/repeat/reminders[]）。
// Phase 1：附乐观锁版本 version（migration 059；旧行/手工建表无 version 列时按 1 读取，不破坏旧测试）。
export function eventView(row) {
  if (!row) return null;
  let reminders = [];
  try {
    const parsed = JSON.parse(row.reminders_json || '[]');
    if (Array.isArray(parsed)) reminders = parsed.filter((minutes) => Number.isInteger(minutes)).sort((a, b) => a - b);
  } catch { reminders = []; }
  const rawVersion = Number(row.version);
  return {
    id: row.id,
    title: row.title,
    start: row.start_at,
    end: row.end_at || null,
    allDay: row.all_day === 1 || row.all_day === true,
    timeZone: eventTimeZoneOf(row.time_zone),
    location: row.location || null,
    repeat: row.repeat_rule || null,
    reminders,
    recurring: !!row.repeat_rule,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: Number.isSafeInteger(rawVersion) && rawVersion >= 1 ? rawVersion : 1,
    sourceKind: row.source_kind || null,
    sourceBasis: row.source_basis || null,
    sourceConversationId: row.source_conversation_id || null,
    sourceMessageId: row.source_message_id || null,
    sourceTurnId: row.source_turn_id || null,
    taskId: row.task_id || null,
    projectId: row.project_id || null,
    eventId: row.event_id || null,
  };
}

// 一次具体发生 → 对外发生视图：id 带上发生时刻（同一天程的多日发生互不覆盖）。
// Phase 1.5B：附所属事件的乐观锁版本 version（加性字段），range 前端删除等写操作必须回传 expectedVersion。
export function occurrenceView(event, occurrence) {
  return {
    id: event.id + '@' + new Date(occurrence.startMs).toISOString(),
    eventId: event.id,
    version: event.version,
    title: event.title,
    start: new Date(occurrence.startMs).toISOString(),
    end: event.end ? new Date(occurrence.endMs).toISOString() : null,
    allDay: occurrence.allDay === true,
    timeZone: eventTimeZoneOf(event.timeZone),
    location: event.location,
    repeat: event.repeat,
    reminders: event.reminders,
    recurring: event.recurring,
    dayKey: occurrence.dayKey || dayKeyOf(occurrence.startMs),
  };
}

// 时间冲突：只比「有时间段且非全天」的发生；相邻（10:00 结束 = 10:00 开始）不算冲突。
// 返回 [{a, b, titleA, titleB, start, end, overlapMs}]，按开始时间排序，最多 limit 条。
export function conflictsOf(occurrences, { limit = EVENT_CONFLICT_LIMIT } = {}) {
  const timed = (Array.isArray(occurrences) ? occurrences : [])
    .filter((item) => item && item.allDay !== true && Number.isFinite(item.startMs) && Number.isFinite(item.endMs) && item.endMs > item.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const out = [];
  for (let i = 0; i < timed.length; i += 1) {
    for (let j = i + 1; j < timed.length; j += 1) {
      const a = timed[i], b = timed[j];
      if (b.startMs >= a.endMs) break; // 已按开始时间排序：后面的更晚，不会与 a 重叠
      const overlapMs = Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs);
      if (overlapMs <= 0) continue;
      out.push({
        a: a.eventId,
        b: b.eventId,
        titleA: a.title,
        titleB: b.title,
        start: new Date(Math.max(a.startMs, b.startMs)).toISOString(),
        end: new Date(Math.min(a.endMs, b.endMs)).toISOString(),
        overlapMs,
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}
