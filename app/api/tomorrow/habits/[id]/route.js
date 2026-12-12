// 单个习惯：改名/改频次（PATCH）或删除（DELETE）。
// PATCH  /api/tomorrow/habits/[id]  → {name?, frequency?}，至少一个；不属于当前账号 → 404
// DELETE /api/tomorrow/habits/[id]  → 删习惯并级联删打卡（返回 checkinsRemoved）
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { deleteHabit, updateHabit } from '@/server/tomorrow/habits/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const id = (await params).id;
  const result = updateHabit(session.actor, id, parsed.body);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}

export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const id = (await params).id;
  const result = deleteHabit(session.actor, id);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
