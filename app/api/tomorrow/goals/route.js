// 目标列表 / 新建入口（P1 习惯与目标，2026-12-12）。
// GET  /api/tomorrow/goals → 当前账号目标列表（含 progress：ratio/pct/remaining/done/over 与 daysLeft）
// POST /api/tomorrow/goals → 新建（name、target > 0；current ≥ 0；unit/deadline 可选；每账号上限 200）
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { createGoal, listGoals } from '@/server/tomorrow/habits/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const result = listGoals(session.actor);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const result = createGoal(session.actor, parsed.body);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
