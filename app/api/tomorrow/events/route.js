import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { createEventFor, listEventsFor } from '@/server/tomorrow/application/scheduleEvents';

export const dynamic = 'force-dynamic';

function reply(result, headers) {
  return Response.json(result.body, { status: result.status, headers });
}

// 日程列表（未展开的实体）。区间视图/展开走 /api/tomorrow/events/range。
export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const raw = Number(new URL(request.url).searchParams.get('limit'));
  return reply(listEventsFor(session.actor, { limit: Number.isFinite(raw) ? raw : undefined }), session.headers);
}

// 新建日程：{title, start, end?, allDay?, location?, repeat?, reminders?[]} → 201 + 冲突提示。
export async function POST(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  return reply(createEventFor(session.actor, parsed.body), session.headers);
}
