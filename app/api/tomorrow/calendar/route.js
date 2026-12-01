import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createDefaultCalendarStore } from '@/server/tomorrow/calendarStore';
import { relationOf, bucketGroupOf, entryStartAtOf, deriveCalendarEntries, CALENDAR_BUCKETS, CALENDAR_RULE_NOTE } from '@/server/tomorrow/calendarRelation';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { recordCalendarSaved } from '@/server/tomorrow/events/ingest';
import { discoveryDb, CURRENT_EVENT_SQL, currentFeedbackIds } from '@/server/tomorrow/discovery/eventReader';

export const dynamic = 'force-dynamic';

// C1 日历读口/写口（FIX-C1 契约对齐，后端改前端零改动）：
//   GET    → buckets 分组形态（{label,bucket,items[{id,title,when,startAt,expired,conflicts:[{id,title}]}]} 五桶）
//            + 扁平 items/counts/conflicts 双字段兼容
//   POST   {title, when|startAt, endAt?, allDay?, requestId?} → 新建（when 优先；requestId 幂等；ownerWriteSession 限流）
//          {action:'derive', eventId, requestId?} → 从当前 actor 的有效事件推导单条日程（服务端取标题/时间/来源）
//   DELETE ?id= → 删除（ownerWriteSession）
// 本路由不接 timingInfer（judge4 接线留给 Claude 泳道）。
const store = createDefaultCalendarStore();

export function GET(request) {
  return readForOwner(request, (actor) => {
    const entries = store.list({ actor });
    const grouped = bucketGroupOf({ entries, now: Date.now(), windowHours: 24 * 7 });
    return {
      object: 'calendar',
      buckets: grouped.buckets, // C2 契约形态
      items: grouped.items, // 旧契约兼容（扁平，含 when/startAt/expired/conflicts）
      counts: grouped.counts,
      conflicts: grouped.conflicts,
      bucketsNames: CALENDAR_BUCKETS,
      rule: CALENDAR_RULE_NOTE,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body;
  try { body = await request.json(); } catch {
    return Response.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json(errorBody('demo.invalid_input', '日历条目必须是对象'), { status: 400 });
  }
  let input;
  const inferredRequest = body.action === 'derive';
  if (inferredRequest) {
    // 客户端只选择一个来源；标题、时间和推断来源都必须来自服务端且按会话 actor 隔离。
    if (typeof body.eventId !== 'string' || !body.eventId.trim()
      || ['title', 'when', 'startAt', 'endAt', 'allDay', 'inferred', 'derivedFrom', 'eventIds'].some((key) => key in body)
      || (body.requestId !== undefined && (typeof body.requestId !== 'string' || !body.requestId.trim()))) {
      return Response.json(errorBody('demo.invalid_input', '推导入口仅接受单个 eventId 和可选 requestId'), { status: 400 });
    }
    let event;
    try {
      event = discoveryDb().prepare(`SELECT e.event_id, e.text, e.tags_json
        FROM tomorrow_events e WHERE e.actor=$actor AND e.event_id=$eventId AND ${CURRENT_EVENT_SQL}`)
        .get({ actor: session.actor, eventId: body.eventId, feedbackIds: currentFeedbackIds(session.actor) });
    } catch {
      return Response.json(errorBody('demo.storage_error', '事件来源读取失败，请重试'), { status: 503 });
    }
    if (!event) return Response.json(errorBody('demo.not_found', '有效的事件来源不存在'), { status: 404 });
    let tags;
    try { tags = JSON.parse(event.tags_json); } catch { tags = null; }
    const derived = deriveCalendarEntries({ events: [{ id: event.event_id, title: event.text, startAt: tags?.T3?.value }] });
    if (derived.entries.length !== 1) {
      return Response.json(errorBody('demo.invalid_input', '来源事件缺少合法标题或明确时间，无法推导日程'), { status: 400 });
    }
    input = { ...derived.entries[0], requestId: body.requestId ?? derived.entries[0].id };
  } else {
    if (body.action !== undefined || (body.inferred !== undefined && body.inferred !== false)) {
      return Response.json(errorBody('demo.invalid_input', '手工日历入口不接受推断标记；推断条目须由事件来源生成'), { status: 400 });
    }
    input = { title: body.title, startAt: entryStartAtOf(body), endAt: body.endAt, allDay: body.allDay, requestId: body.requestId };
  }
  const r = store.create({ ...input, actor: session.actor });
  if (!r.ok) return Response.json(errorBody('demo.' + r.code, r.message), {
    status: r.code === 'storage_error' ? 503 : r.code === 'conflict' ? 409 : 400,
  });
  const rel = relationOf({ entry: r.entry });
  // 期一埋点④：日历写成功 → 深档事件（尽力而为）
  // 已有来源事件的推导不再写一个 calendar 事件，避免把同一信息循环记为新来源。
  if (!inferredRequest && r.entry && r.created !== false){ try{ recordCalendarSaved({ actor: session.actor, entry: r.entry }); }catch(_){ /* 事件丢失只丢溯源 */ } }
  return Response.json({
    object: 'calendar-entry',
    entry: r.entry,
    created: r.created !== false, // requestId 命中已存在条目时 created:false
    ...(inferredRequest ? { note: '根据事件时间推断，待确认' } : {}),
    relation: rel.ok ? { bucket: rel.bucket, distanceHours: rel.distanceHours } : null,
  }, { headers: session.headers });
}

export function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  const r = store.remove({ actor: session.actor, id });
  if (!r.ok) return Response.json(errorBody('demo.invalid_input', r.message), { status: 400 });
  return Response.json({ object: 'calendar-delete', removed: r.removed, id }, { headers: session.headers });
}
