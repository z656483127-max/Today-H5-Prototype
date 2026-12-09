// 日记（cc 2026-12-09，对齐 Today「今天的每日记录 / 和我聊聊，日子会慢慢被记录下来」）：GET 最近的日记列表（每天一篇，只从他那天说的话里写）。
// 缺的 / 原话变了作废的日子在后台补写（updating=true，前端稍后再取一次）；作废的不给正文（state=stale）。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { diariesForOwner } from '@/server/tomorrow/application/diaries';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const limit = Number(new URL(request.url).searchParams.get('limit') || 14);
  const r = diariesForOwner(session.actor, { limit: Number.isFinite(limit) ? limit : 14 });
  return Response.json(r, { status: r.ok ? 200 : 503, headers: session.headers });
}
