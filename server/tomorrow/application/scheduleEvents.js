// 日程应用服务（P0 日程/日历，2026-12-12，L4）。
// 职责：开关门禁、入参归一（calendar/eventContract）、重复展开（calendar/rrule）、提醒触发时刻（calendar/reminders）、
// 时间冲突判定，以及稳定的 HTTP 语义；持久化只经 L3 calendar/eventStore，不直接碰 SQLite。
// 视图：日/周/月由前端选择 from/to，服务端只按区间展开（同一次 range 端点）。
import { storeBackend } from '../../store/index.js';
import { errorBody } from '../errorEnvelope.js';
import {
  EVENT_DEFAULT_TIME_ZONE,
  conflictsOf,
  eventTimeZoneOf,
  eventView,
  isLocalMidnightInZone,
  normalizeEventInput,
  normalizeEventPatch,
  occurrenceView,
  parseEventInstant,
  EVENT_LIST_LIMIT,
  EVENT_CONFLICT_LIMIT,
} from '../calendar/eventContract.js';
import { dayKeyOf, dayKeyToMs, expandOccurrences } from '../calendar/rrule.js';
import { reminderFireTimes } from '../calendar/reminders.js';
import {
  getScheduleEvent,
  insertScheduleEvent,
  listScheduleEvents,
  softDeleteScheduleEvent,
  updateScheduleEvent,
} from '../calendar/eventStore.js';

export const CALENDAR_EVENTS_ENV = 'TOMORROW_CALENDAR_EVENTS';
export const RANGE_DEFAULT_DAYS = 7;
export const RANGE_MAX_SPAN_DAYS = 366;
export const RANGE_MAX_OCCURRENCES = 500;

// 默认开（P0 主线能力）；显式 =0 时端点 404，前端回落为原「今天的日程」。
export function calendarEventsEnabled(env = process.env) {
  return String(env && env[CALENDAR_EVENTS_ENV] !== undefined ? env[CALENDAR_EVENTS_ENV] : '1') !== '0';
}

function disabled() {
  return { status: 404, body: errorBody('demo.feature_disabled', '日程接口未开启（' + CALENDAR_EVENTS_ENV + '=0）') };
}

function storageUnavailable() {
  return { status: 503, body: errorBody('demo.storage_required', '日程需要 SQLite 存储') };
}

function storageFailed() {
  return { status: 503, body: errorBody('demo.storage_error', '日程存储读写失败，请重试') };
}

function invalid(message) {
  return { status: 400, body: errorBody('demo.invalid_input', message) };
}

function notFound(message = '日程不存在') {
  return { status: 404, body: errorBody('demo.not_found', message) };
}

// Phase 1.5B：旧日程写入口（PATCH / DELETE / 规则链 / 旧 UI）全部强制携带 expectedVersion（CAS）。
// 版本不匹配 → 409 version_conflict（绝不落成 503）；错误仍走既有 {object:'error', code, message} 信封。
function versionConflict(currentVersion, message = '日程已被别处修改，请刷新后再试') {
  return {
    status: 409,
    body: {
      ...errorBody('version_conflict', message),
      ...(Number.isSafeInteger(currentVersion) && currentVersion >= 1 ? { currentVersion } : {}),
    },
  };
}

// expectedVersion 必填且必须是正整数（不接受数字字符串 / 浮点 / 0 / 负数 / 布尔），缺失或非法 → 400。
function readExpectedVersion(value, action) {
  if (value === undefined || value === null) {
    return { ok: false, message: action + '日程必须提供 expectedVersion（当前版本，正整数）' };
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return { ok: false, message: 'expectedVersion 必须是正整数（当前日程版本）' };
  }
  return { ok: true, value };
}

function guard() {
  if (!calendarEventsEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  return null;
}

function safeList(actor, options) {
  try { return { rows: listScheduleEvents(actor, options) }; } catch { return { error: storageFailed() }; }
}

// 把存储事件展开成 [fromMs,toMs) 内的具体发生（内部结构带 startMs/endMs 供冲突/提醒计算）。
function expandRows(rows, { fromMs, toMs, limit = RANGE_MAX_OCCURRENCES }) {
  const occurrences = [];
  let truncated = false;
  for (const event of rows) {
    const result = expandOccurrences(
      { start: Date.parse(event.start), end: event.end ? Date.parse(event.end) : null, allDay: event.allDay, repeat: event.repeat },
      { fromMs, toMs, limit: Math.max(1, limit - occurrences.length) },
    );
    if (result.truncated) truncated = true;
    if (!result.occurrences.length) continue;
    for (const occurrence of result.occurrences) {
      if (occurrences.length >= limit) { truncated = true; break; }
      occurrences.push({ ...occurrence, eventId: event.id, title: event.title, reminders: event.reminders, event });
    }
  }
  occurrences.sort((a, b) => a.startMs - b.startMs || a.eventId.localeCompare(b.eventId));
  return { occurrences: occurrences.slice(0, limit), truncated };
}

// 新建/更新后的冲突检查：只比「该日程的发生」与「同账号其它日程在同窗口的发生」。
function conflictsForEvent(actor, event) {
  const startMs = Date.parse(event.start);
  if (!Number.isFinite(startMs)) return [];
  const endMs = event.end ? Date.parse(event.end) : startMs + 864e5;
  const listed = safeList(actor, { limit: EVENT_LIST_LIMIT * 2 });
  if (listed.error) return [];
  const { occurrences } = expandRows(listed.rows, { fromMs: startMs, toMs: endMs + 1, limit: EVENT_LIST_LIMIT });
  const related = occurrences.filter((item) => item.eventId === event.id || (item.startMs < endMs && item.endMs > startMs));
  return conflictsOf(related, { limit: EVENT_CONFLICT_LIMIT }).filter((pair) => pair.a === event.id || pair.b === event.id);
}

function rangeBounds(fromRaw, toRaw, now = Date.now()) {
  const fallbackDay = dayKeyToMs(dayKeyOf(now));
  if (fromRaw === null && toRaw === null) {
    return { ok: true, fromMs: fallbackDay, toMs: fallbackDay + RANGE_DEFAULT_DAYS * 864e5 };
  }
  const from = fromRaw === null || fromRaw === undefined || fromRaw === ''
    ? { ok: true, ms: fallbackDay }
    : parseEventInstant(String(fromRaw), { label: 'from' });
  if (!from.ok) return from;
  const to = toRaw === null || toRaw === undefined || toRaw === ''
    ? { ok: true, ms: from.ms + 864e5 }
    : parseEventInstant(String(toRaw), { label: 'to', endOfDay: true });
  if (!to.ok) return to;
  if (!(from.ms < to.ms)) return { ok: false, message: 'to 必须晚于 from' };
  if (to.ms - from.ms > RANGE_MAX_SPAN_DAYS * 864e5) {
    return { ok: false, message: '区间最长 ' + RANGE_MAX_SPAN_DAYS + ' 天' };
  }
  return { ok: true, fromMs: from.ms, toMs: to.ms };
}

export function listEventsFor(actor, { limit = 100 } = {}) {
  const blocked = guard();
  if (blocked) return blocked;
  const n = Number(limit);
  const max = Number.isInteger(n) && n > 0 ? Math.min(n, EVENT_LIST_LIMIT) : 100;
  const listed = safeList(actor, { limit: max });
  if (listed.error) return listed.error;
  return { status: 200, body: { object: 'list', items: listed.rows, total: listed.rows.length } };
}

export function getEventFor(actor, id) {
  const blocked = guard();
  if (blocked) return blocked;
  let event;
  try { event = getScheduleEvent(actor, id); } catch { return storageFailed(); }
  if (!event) return notFound();
  return { status: 200, body: { object: 'event', event } };
}

export function createEventFor(actor, body) {
  const blocked = guard();
  if (blocked) return blocked;
  const normalized = normalizeEventInput(body);
  if (!normalized.ok) return invalid(normalized.message);
  let event;
  try { event = insertScheduleEvent(actor, normalized.value); } catch { return storageFailed(); }
  if (!event) return storageFailed();
  const conflicts = conflictsForEvent(actor, event);
  return {
    status: 201,
    body: { object: 'event', event, conflicts, conflict: conflicts.length > 0 },
  };
}

export function updateEventFor(actor, id, body) {
  const blocked = guard();
  if (blocked) return blocked;
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  const expected = readExpectedVersion(source ? source.expectedVersion : undefined, '修改');
  if (!expected.ok) return invalid(expected.message);
  if (!source) return invalid('请求体必须是 JSON 对象');
  // expectedVersion 参与 CAS 校验但不属于可更新字段：先摘出再走原有字段归一（未知字段仍 400）。
  const { expectedVersion: _expected, ...patchBody } = source;
  // 没有任何有效更新字段（仅 expectedVersion / 仅 undefined）→ 保持旧 400「没有要更新的字段」。
  if (Object.keys(patchBody).every((key) => patchBody[key] === undefined)) return invalid('没有要更新的字段');
  // Phase 1.5B 复审修复（task-58）：先读 current 再归一 —— 未显式传 timeZone 时，非默认时区事件必须沿用
  // current.timeZone 解析 naive/纯日期 start/end 并校验最终 allDay；默认上海事件保持旧宽松路径（零回归）。
  //   · 显式非空 timeZone（合法 IANA）→ 按该时区解析/校验，并写 time_zone（不同时区且未触及 start/allDay → 400）；
  //   · timeZone 缺省 → 沿用 current.timeZone：非默认时区经注入 currentTimeZone 走显式解析（归一后剔除，不重写 time_zone 列）；
  //     默认 Asia/Shanghai → 原 normalizeEventPatch(patchBody) 旧路径（permissive）。
  //   · timeZone 显式 null/空串/非字符串/非法字符串 → 仍由 normalizeEventPatch / 时区校验返回 400（与既有 HTTP 契约一致）。
  let current;
  try { current = getScheduleEvent(actor, id); } catch { return storageFailed(); }
  if (!current) return notFound();
  const currentTimeZone = eventTimeZoneOf(current.timeZone);
  const rawTimeZone = patchBody.timeZone;
  const timeZoneExplicitlyProvided = typeof rawTimeZone === 'string'
    ? rawTimeZone.trim() !== ''
    : (rawTimeZone !== undefined && rawTimeZone !== null);
  const injectCurrentTimeZone = rawTimeZone === undefined && currentTimeZone !== EVENT_DEFAULT_TIME_ZONE;
  const normalized = normalizeEventPatch(injectCurrentTimeZone ? { ...patchBody, timeZone: currentTimeZone } : patchBody);
  if (!normalized.ok) return invalid(normalized.message);
  const timeZoneProvided = timeZoneExplicitlyProvided && typeof normalized.patch.timeZone === 'string';
  const targetTimeZone = timeZoneProvided ? normalized.patch.timeZone : currentTimeZone;
  // 注入只为按当前时区解析；未显式提供 → 不重写 time_zone 列（沿用 current）。
  if (injectCurrentTimeZone) delete normalized.patch.timeZone;
  const hasStartPatch = normalized.patch.start !== undefined;
  const hasAllDayPatch = normalized.patch.allDay !== undefined;
  // task-59（B2）：换时区必须重述时间——提供 start，或 allDay 值发生真实变化（true→false / false→true）。
  // 提交与当前相同的 allDay（如 current=false 时提交 {allDay:false}）不算语义变化 → 仍 TIMEZONE_CHANGE_REQUIRES_TIME 等价位 400。
  const currentAllDay = current.allDay === true;
  const allDayValueChanged = hasAllDayPatch && normalized.patch.allDay !== currentAllDay;
  if (timeZoneProvided && targetTimeZone !== currentTimeZone && !(hasStartPatch || allDayValueChanged)) {
    return invalid('更改时区必须同时提供 start 或实际改变 allDay（当前 allDay=' + currentAllDay + '；仅提交与当前相同的 allDay 值不算）；仅改 title/location/repeat/reminders 请沿用当前时区 ' + currentTimeZone);
  }
  // task-59（B3）：非默认时区只支持非重复日程（rrule 展开/dayKey/range 仍以 Asia/Shanghai 为日历口径）。
  // 以合并最终态校验：最终 timeZone 非默认且最终 repeat 非空 → 400 零写；旧的非默认重复事件同样冻结，
  // 必须先清空 repeat（或按换时区规则显式改回 Asia/Shanghai）解除该组合后才能继续更新。
  const finalRepeat = normalized.patch.repeat !== undefined ? normalized.patch.repeat : (current.repeat || null);
  if (targetTimeZone !== EVENT_DEFAULT_TIME_ZONE && finalRepeat) {
    return invalid('非默认时区仅支持非重复日程：timeZone=' + targetTimeZone + ' 不支持 repeat=' + finalRepeat + '；range/dayKey/重复展开以 Asia/Shanghai 为日历口径，请改用 Asia/Shanghai 或清空 repeat');
  }
  const nextStartMs = normalized.patch.startMs !== undefined ? normalized.patch.startMs : Date.parse(current.start);
  const nextEndMs = normalized.patch.end !== undefined
    ? (normalized.patch.end === null ? null : Date.parse(normalized.patch.end))
    : (current.end ? Date.parse(current.end) : null);
  if (nextEndMs !== null && Number.isFinite(nextEndMs) && Number.isFinite(nextStartMs) && nextEndMs < nextStartMs) {
    return invalid('end 不得早于 start');
  }
  // 全天最终态一致性：在「显式 timeZone 或 非默认 current 时区」时执行（默认上海旧路径保持原宽松语义）。
  const nextAllDay = hasAllDayPatch ? normalized.patch.allDay === true : current.allDay === true;
  const enforceAllDayMidnight = timeZoneProvided || currentTimeZone !== EVENT_DEFAULT_TIME_ZONE;
  if (enforceAllDayMidnight && nextAllDay && Number.isFinite(nextStartMs) && !isLocalMidnightInZone(nextStartMs, targetTimeZone)) {
    return invalid('全天日程的 start 必须是 ' + targetTimeZone + ' 当地 00:00');
  }
  let result;
  try { result = updateScheduleEvent(actor, id, normalized.patch, { expectedVersion: expected.value }); } catch { return storageFailed(); }
  if (!result.ok) {
    if (result.code === 'not_found') return notFound();
    if (result.code === 'version_conflict') return versionConflict(result.currentVersion);
    if (result.code === 'version_unavailable') return versionConflict(undefined, '日程缺少版本信息，无法安全修改，请刷新后再试');
    return storageFailed();
  }
  const conflicts = result.event ? conflictsForEvent(actor, result.event) : [];
  return { status: 200, body: { object: 'event', event: result.event, changed: result.changed, conflicts, conflict: conflicts.length > 0 } };
}

// 删除同样必须带版本：deleteEventFor(actor, id, { expectedVersion })；陈旧 → 409 且不删。
export function deleteEventFor(actor, id, options = {}) {
  const blocked = guard();
  if (blocked) return blocked;
  const expected = readExpectedVersion(options && typeof options === 'object' ? options.expectedVersion : undefined, '删除');
  if (!expected.ok) return invalid(expected.message);
  let result;
  try { result = softDeleteScheduleEvent(actor, id, { expectedVersion: expected.value }); } catch { return storageFailed(); }
  if (!result.ok) {
    if (result.code === 'not_found') return notFound();
    if (result.code === 'version_conflict') return versionConflict(result.currentVersion);
    if (result.code === 'version_unavailable') return versionConflict(undefined, '日程缺少版本信息，无法安全删除，请刷新后再试');
    return storageFailed();
  }
  return { status: 200, body: { object: 'event-delete', removed: true, id: result.id, version: result.version } };
}

// /api/tomorrow/events/range?from&to：一次给出区间内的发生、冲突与提醒触发时刻。
// from/to 为空时默认「今天起 7 天」（东八区）；to 为纯日期时含当天整天。
export function rangeFor(actor, { from = null, to = null } = {}) {
  const blocked = guard();
  if (blocked) return blocked;
  const bounds = rangeBounds(from, to);
  if (!bounds.ok) return invalid(bounds.message);
  const listed = safeList(actor, { limit: EVENT_LIST_LIMIT });
  if (listed.error) return listed.error;
  const expanded = expandRows(listed.rows, { fromMs: bounds.fromMs, toMs: bounds.toMs, limit: RANGE_MAX_OCCURRENCES });
  const conflicts = conflictsOf(expanded.occurrences, { limit: EVENT_CONFLICT_LIMIT });
  const reminders = reminderFireTimes(expanded.occurrences, { fromMs: bounds.fromMs, toMs: bounds.toMs });
  const events = expanded.occurrences.map((occurrence) => occurrenceView(occurrence.event, occurrence));
  return {
    status: 200,
    body: {
      object: 'schedule',
      from: new Date(bounds.fromMs).toISOString(),
      to: new Date(bounds.toMs).toISOString(),
      events,
      conflicts,
      reminders,
      counts: { events: events.length, conflicts: conflicts.length, reminders: reminders.length },
      truncated: expanded.truncated,
    },
  };
}

// 测试与前端行为对齐用的纯投影：不写库，只把事件视图转成发生视图。
export function projectOccurrence(event, occurrence) {
  return occurrenceView(event, occurrence);
}

export { eventView };
