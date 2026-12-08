// 记忆页「我对你的了解」（cc 2026-12-08，M3）：GET 返回模型写的画像与新旧状态；需要时后台重写（updating=true，前端稍后再取一次）。
// 依据的事实被改/删后整份不返回正文（state=stale），删掉的事不会还挂在画像里。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { ensureSummary } from '@/server/tomorrow/application/memorySummary';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const r = ensureSummary(session.actor);
  return Response.json(r, { status: r.ok ? 200 : 503, headers: session.headers });
}
