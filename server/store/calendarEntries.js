import { createDefaultCalendarStore } from '../tomorrow/calendarStore.js';
import { relationOf, bucketGroupOf, entryStartAtOf, deriveCalendarEntries, CALENDAR_BUCKETS, CALENDAR_RULE_NOTE } from '../tomorrow/calendarRelation.js';
import { discoveryDb, CURRENT_EVENT_SQL, currentFeedbackIds } from '../tomorrow/discovery/eventReader.js';

export const calendarEntries = createDefaultCalendarStore();

export function readCalendar(actor) {
  const entries = calendarEntries.list({ actor });
  const { buckets, items, counts, conflicts } = bucketGroupOf({ entries, now: Date.now(), windowHours: 24 * 7 });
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
