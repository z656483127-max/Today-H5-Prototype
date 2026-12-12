import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { deleteEventFor, getEventFor, updateEventFor } from '@/server/tomorrow/application/scheduleEvents';

export const dynamic = 'force-dynamic';

function reply(result, headers) {
  return Response.json(result.body, { status: result.status, headers });
}

export async function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { eventId } = await params;
  return reply(getEventFor(session.actor, String(eventId || '')), session.headers);
}

// 局部更新：只改给定字段；重复规则/提醒按同口径归一。
export async function PATCH(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { eventId } = await params;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  return reply(updateEventFor(session.actor, String(eventId || ''), parsed.body), session.headers);
}

// 删除：软删（deleted_at），重复删除 404。
export async function DELETE(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { eventId } = await params;
  return reply(deleteEventFor(session.actor, String(eventId || '')), session.headers);
}
