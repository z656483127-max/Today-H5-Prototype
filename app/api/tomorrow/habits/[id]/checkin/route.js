// 习惯打卡（P1 习惯与目标，2026-12-12）。
// POST   /api/tomorrow/habits/[id]/checkin      体可空或 {day}；缺省今天；同日重复 → already:true（幂等）
// DELETE /api/tomorrow/habits/[id]/checkin?day= 撤销打卡（幂等：本来没打 → removed:false 仍 200）
// 只允许最近 90 天（含今天）内的日期；未来日 400。返回新投影（streak / heatmap 由服务端算，前端不自算）。
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { checkinHabit, uncheckinHabit } from '@/server/tomorrow/habits/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const id = (await params).id;
  const result = checkinHabit(session.actor, id, parsed.body);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}

export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const id = (await params).id;
  let day;
  try { day = new URL(request.url).searchParams.get('day') || undefined; } catch { day = undefined; }
  const result = uncheckinHabit(session.actor, id, day);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
