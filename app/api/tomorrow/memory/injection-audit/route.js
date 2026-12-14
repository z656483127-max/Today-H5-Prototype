// P1-5 注入审计只读接口（2026-12-13，对齐总纲「审计即功能」）：
// GET /api/tomorrow/memory/injection-audit → 本人最近若干轮的记忆注入快照（哈希/计数/检索 id，无原文）。
// 会话保护：ownerSession；读口走 L4 application/injectionAudit（health detail 载荷是冻结形状，不往里加字段）。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { readInjectionAudit } from '@/server/tomorrow/application/injectionAudit';

export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const url = new URL(request.url);
  const limit = Number(url.searchParams.get('limit'));
  const result = readInjectionAudit(session.actor, {
    limit: Number.isInteger(limit) && limit > 0 && limit <= 50 ? limit : 20,
  });
  return Response.json(result, {
    status: result.ok ? 200 : result.code === 'storage_error' ? 503 : 400,
    headers: { ...session.headers, 'Cache-Control': 'private, no-store' },
  });
}
