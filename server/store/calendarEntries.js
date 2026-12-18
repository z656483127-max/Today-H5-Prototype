import { createDefaultCalendarStore } from '../tomorrow/calendarStore.js';
import { relationOf, bucketGroupOf, entryStartAtOf, deriveCalendarEntries, CALENDAR_BUCKETS, CALENDAR_RULE_NOTE } from '../tomorrow/calendarRelation.js';
import { discoveryDb, CURRENT_EVENT_SQL, currentFeedbackIds } from '../tomorrow/discovery/eventReader.js';
import { resolveStoreBackend } from './index.js';
import { listScheduleEvents, SCHEDULE_EVENT_LIMIT } from '../tomorrow/calendar/eventStore.js';
import { expandOccurrences } from '../tomorrow/calendar/rrule.js';

export const calendarEntries = createDefaultCalendarStore();

// ============ 统一日程读口（task-125，2026-12-18）============
// 事实源：SQLite `tomorrow_schedule_events`（scheduleEvents.js / calendar/eventStore.js 的读写权威）：
//   · 只读 active 行（eventStore.listScheduleEvents 已带 deleted_at IS NULL + owner 隔离）；
//   · 改期/软删/CAS 后读到的就是 SQLite 当前行；本模块绝不写回、也不自动把旧条目搬进 SQLite；
//   · 非重复日程按事件原 start 输出一条（过期/以后桶仍可见，保持旧 /calendar 的“全量条目”语义）；
//   · 重复日程按 RRULE 在 [now-1d, now+8d) 展开成具体发生（与 rangeFor 同一 expandOccurrences 口径），
//     使“今日/接下来/建议/日负载”能看到今天该发生的那一次。
// 兼容层：旧 `calendar.json`（calendarStore）继续只读合并：
//   · 手工条目与推断条目（inferred:true + derivedFrom）原样保留；推断条目不会被自动当正式日程/迁移；
//   · 同一 id 冲突时 SQLite 权威覆盖旧条目；旧文件本身永不被本读路径改写；
//   · 旧文件读取沿用既有 list() 语义（损坏时降级为空，不拖垮新轨）；SQLite 读失败同样降级为旧轨（保留可用性）。
export const UNIFIED_CALENDAR_PAST_MS = 24 * 3600 * 1000;
export const UNIFIED_CALENDAR_FUTURE_MS = 8 * 24 * 3600 * 1000;
const UNIFIED_CALENDAR_MAX_OCCURRENCES = 1000;

function legacyEntryForRead(entry) {
  const inferred = entry && entry.inferred === true;
  return {
    ...entry,
    inferred,
    derivedFrom: inferred && Array.isArray(entry.derivedFrom) ? [...entry.derivedFrom] : [],
    source: 'legacy',
  };
}

// SQLite 事件视图 → 旧 calendar item 契约（startAt/when/endAt/allDay/inferred/derivedFrom/requestId/createdAt）。
function scheduleEntryForRead(event, occurrence) {
  const hasRepeat = !!event.repeat;
  const occurrenceStartMs = occurrence ? occurrence.startMs : Date.parse(event.start);
  const id = hasRepeat && occurrence
    ? event.id + '@' + new Date(occurrence.startMs).toISOString()
    : event.id;
  const endAt = event.end
    ? (occurrence ? new Date(occurrence.endMs).toISOString() : event.end)
    : null;
  return {
    id,
    title: event.title,
    startAt: occurrence && hasRepeat ? new Date(occurrenceStartMs).toISOString() : event.start,
    endAt,
    allDay: event.allDay === true,
    inferred: false,
    derivedFrom: [],
    requestId: null,
    createdAt: event.createdAt || null,
    source: 'schedule',
    eventId: event.id,
    version: event.version,
    repeat: event.repeat || null,
    recurring: hasRepeat,
    location: event.location || null,
    reminders: Array.isArray(event.reminders) ? [...event.reminders] : [],
    updatedAt: event.updatedAt || null,
  };
}

export function scheduleEntriesForRead(actor, { now = Date.now() } = {}) {
  if (resolveStoreBackend() !== 'sqlite') return [];
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  let events;
  try { events = listScheduleEvents(actor, { limit: SCHEDULE_EVENT_LIMIT }); } catch { return []; }
  const fromMs = nowMs - UNIFIED_CALENDAR_PAST_MS;
  const toMs = nowMs + UNIFIED_CALENDAR_FUTURE_MS;
  const out = [];
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || !Number.isFinite(Date.parse(event.start))) continue;
    if (!event.repeat) { out.push(scheduleEntryForRead(event, null)); continue; }
    const startMs = Date.parse(event.start);
    const endMs = event.end ? Date.parse(event.end) : null;
    const expanded = expandOccurrences({
      start: startMs,
      end: Number.isFinite(endMs) && endMs >= startMs ? endMs : null,
      allDay: event.allDay === true,
      repeat: event.repeat,
    }, { fromMs, toMs, limit: UNIFIED_CALENDAR_MAX_OCCURRENCES });
    for (const occurrence of expanded.occurrences) {
      if (out.length >= UNIFIED_CALENDAR_MAX_OCCURRENCES) break;
      out.push(scheduleEntryForRead(event, occurrence));
    }
  }
  out.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || String(a.id).localeCompare(String(b.id)));
  return out;
}

/** 统一读口（原始条目）：SQLite 权威日程 + 旧 calendar.json 兼容条目（SQLite 同 id 覆盖旧条目）。 */
export function readUnifiedCalendarEntries(actor, { now = Date.now() } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const byId = new Map();
  let legacy = [];
  try { legacy = calendarEntries.list({ actor }) || []; } catch { legacy = []; }
  for (const entry of Array.isArray(legacy) ? legacy : []) {
    if (!entry || typeof entry.id !== 'string' || !entry.id) continue;
    byId.set(entry.id, legacyEntryForRead(entry));
  }
  for (const entry of scheduleEntriesForRead(actor, { now: nowMs })) byId.set(entry.id, entry);
  return [...byId.values()];
}

export function readCalendar(actor, { now = Date.now() } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const entries = readUnifiedCalendarEntries(actor, { now: nowMs });
  const { buckets, items, counts, conflicts } = bucketGroupOf({ entries, now: nowMs, windowHours: 24 * 7 });
  // bucketGroupOf 只投影旧契约字段；这里加性补回来源信息（不删改旧字段），便于前端/测试区分正式日程与旧兼容条目。
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const item of items) {
    const entry = item && byId.get(item.id);
    if (!entry) continue;
    item.source = entry.source === 'schedule' ? 'schedule' : 'legacy';
    if (entry.source === 'schedule') {
      item.eventId = entry.eventId;
      item.version = entry.version;
      item.repeat = entry.repeat;
      item.recurring = entry.recurring === true;
      item.location = entry.location || null;
      item.reminders = Array.isArray(entry.reminders) ? [...entry.reminders] : [];
    }
  }
  return { buckets, items, counts, conflicts, bucketsNames: CALENDAR_BUCKETS, rule: CALENDAR_RULE_NOTE };
}

export function sourceForEntry(actor, eventId) {
  let event;
  try {
    event = discoveryDb().prepare(`SELECT e.event_id, e.text, e.tags_json FROM tomorrow_events e
      WHERE e.actor=$actor AND e.event_id=$eventId AND ${CURRENT_EVENT_SQL}`)
      .get({ actor, eventId, feedbackIds: currentFeedbackIds(actor) });
  } catch {
    return { ok: false, status: 503, code: 'storage_error', message: '事件来源读取失败，请重试' };
  }
  if (!event) return { ok: false, status: 404, code: 'not_found', message: '有效的事件来源不存在' };
  let tags;
  try { tags = JSON.parse(event.tags_json); } catch { tags = null; }
  const derived = deriveCalendarEntries({ events: [{ id: event.event_id, title: event.text, startAt: tags?.T3?.value }] });
  if (derived.entries.length !== 1) {
    return { ok: false, status: 400, code: 'invalid_input', message: '来源事件缺少合法标题或明确时间，无法推导日程' };
  }
  return { ok: true, entry: derived.entries[0] };
}

export function saveEntry(actor, input, inferred) {
  const entry = inferred ? input : { title: input.title, startAt: entryStartAtOf(input),
    endAt: input.endAt, allDay: input.allDay, requestId: input.requestId };
  const result = calendarEntries.create({ ...entry, actor });
  if (!result.ok) return result;
  const relation = relationOf({ entry: result.entry });
  return { ...result, relation: relation.ok ? { bucket: relation.bucket, distanceHours: relation.distanceHours } : null };
}

export function derivationSources(actor) {
  try {
    const rows = discoveryDb().prepare(`SELECT e.event_id,e.text,e.tags_json FROM tomorrow_events e
      WHERE e.actor=$actor AND ${CURRENT_EVENT_SQL} ORDER BY e.recorded_at DESC`)
      .all({ actor, feedbackIds: currentFeedbackIds(actor) });
    const items = [];
    for (const row of rows) {
      let tags;
      try { tags = JSON.parse(row.tags_json); } catch { continue; }
      const derived = deriveCalendarEntries({ events: [{ id: row.event_id, title: row.text, startAt: tags?.T3?.value }] });
      if (derived.entries.length === 1) items.push({ eventId: row.event_id, title: row.text, startAt: derived.entries[0].startAt });
      if (items.length === 100) break;
    }
    return { ok: true, object: 'calendar-derivation-sources', items };
  } catch {
    return { ok: false, code: 'calendar.storage_error', message: '无法读取可推断事件，请重试' };
  }
}
