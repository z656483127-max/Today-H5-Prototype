import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createDefaultCalendarStore } from '@/server/tomorrow/calendarStore';
import { relationOf, bucketGroupOf, entryStartAtOf, CALENDAR_BUCKETS, CALENDAR_RULE_NOTE } from '@/server/tomorrow/calendarRelation';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { recordCalendarSaved } from '@/server/tomorrow/events/ingest';

export const dynamic = 'force-dynamic';

// C1 日历读口/写口（FIX-C1 契约对齐，后端改前端零改动）：
//   GET    → buckets 分组形态（{label,bucket,items[{id,title,when,startAt,expired,conflicts:[{id,title}]}]} 五桶）
//            + 扁平 items/counts/conflicts 双字段兼容
//   POST   {title, when|startAt, endAt?, allDay?, requestId?} → 新建（when 优先；requestId 幂等；ownerWriteSession 限流）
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
  const startAt = entryStartAtOf(body); // when 优先，向后兼容 startAt
  const r = store.create({ actor: session.actor, title: body.title, startAt, endAt: body.endAt, allDay: body.allDay, requestId: body.requestId });
  if (!r.ok) return Response.json(errorBody('demo.invalid_input', r.message), { status: 400 });
  const rel = relationOf({ entry: r.entry });
  // 期一埋点④：日历写成功 → 深档事件（尽力而为）
  if (r.entry && r.created !== false){ try{ recordCalendarSaved({ actor: session.actor, entry: r.entry }); }catch(_){ /* 事件丢失只丢溯源 */ } }
  return Response.json({
    object: 'calendar-entry',
    entry: r.entry,
    created: r.created !== false, // requestId 命中已存在条目时 created:false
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
