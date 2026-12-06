import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { tckEnabled, startTckGeneration } from '@/server/tomorrow/application/tckCards';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// 后台生成：立即 202；页面轮询 GET /api/tomorrow/tck/today 看 generating 与 cards。超每日上限 429。
export function POST(request) {
  if (!tckEnabled()) return new Response(null, { status: 404 });
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const r = startTckGeneration(session.actor);
  return Response.json(r.body, { status: r.status, headers: session.headers });
}
