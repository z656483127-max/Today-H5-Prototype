// 习惯列表 / 新建入口（P1 习惯与目标，2026-12-12）。
// GET  /api/tomorrow/habits  → 当前账号的习惯列表（含 streak、今天是否已打卡、近 90 天热力图）
// POST /api/tomorrow/habits  → 新建（name 1–40 字、frequency = daily|weekly；每账号上限 200）
// 会话与限流统一走 ownerRead（ownerSession/ownerWriteSession），响应信封 {object, ...} / {object:'error', code, message}。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { createHabit, listHabits } from '@/server/tomorrow/habits/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const result = listHabits(session.actor);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const result = createHabit(session.actor, parsed.body);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
