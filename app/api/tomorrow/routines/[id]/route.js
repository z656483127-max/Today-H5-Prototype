// 单条例程：改（标题/时间表/动作/启停）或删。
// PATCH  /api/tomorrow/routines/[id]  → 部分更新；改时间表或重新启用会重算 nextRunAt
// DELETE /api/tomorrow/routines/[id]  → 删除（不属于当前账号 → 404）
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { deleteRoutine, updateRoutine } from '@/server/tomorrow/routines/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const id = (await params).id;
  const result = updateRoutine(session.actor, id, parsed.body);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}

export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const id = (await params).id;
  const result = deleteRoutine(session.actor, id);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
