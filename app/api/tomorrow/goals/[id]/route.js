// 单个目标：改（名字/目标值/当前值/单位/截止日）或删。
// PATCH  /api/tomorrow/goals/[id] → 任意子集，至少一个；不属于当前账号 → 404
// DELETE /api/tomorrow/goals/[id] → 删除；不存在 → 404
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { deleteGoal, updateGoal } from '@/server/tomorrow/habits/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const id = (await params).id;
  const result = updateGoal(session.actor, id, parsed.body);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}

export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const id = (await params).id;
  const result = deleteGoal(session.actor, id);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
