// 某一天的日记（cc 2026-12-09）：GET 读；DELETE 删掉这篇（同样的原话不再重写，那天后来又说了新话才重新写）。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { diaryForOwner, deleteDiary } from '@/server/tomorrow/application/diaries';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const statusOf = (code) => (code === 'invalid_input' ? 400 : code === 'not_found' ? 404 : 503);

export async function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { day } = await params;
  const r = diaryForOwner(session.actor, day);
  if (!r.ok) return Response.json(errorBody('diary.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json(r, { headers: session.headers });
}

export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const { day } = await params;
  const r = deleteDiary(session.actor, day);
  if (!r.ok) return Response.json(errorBody('diary.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ ok: true, object: 'diary.deleted', day: r.day }, { headers: session.headers });
}
