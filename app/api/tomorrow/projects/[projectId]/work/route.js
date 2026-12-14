// 项目工作记忆读口（W2，2026-12-14，只读）：GET /api/tomorrow/projects/:id/work
// 聚合 项目 + 项目任务 + 材料(产物) + 相关记忆(去重) + 时间线 + 统计 + 追溯入口。
// owner 隔离：ownerSession 鉴权；不存在或他人项目 → 404（不泄漏）。只读：不写库、不调模型。
// 字段契约见 docs/plan/2026-12-14-work-aggregate-contract.md。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { getProjectWork } from '@/server/tomorrow/application/workMemory';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  try {
    const { projectId } = await params;
    const q = new URL(request.url).searchParams;
    const result = getProjectWork(session.actor, String(projectId || ''), { limit: q.get('limit') });
    return Response.json(result.body, { status: result.status, headers: session.headers });
  } catch {
    return Response.json(errorBody('work.storage_error', '工作记忆暂时读不了，请重试'), { status: 503, headers: session.headers });
  }
}
