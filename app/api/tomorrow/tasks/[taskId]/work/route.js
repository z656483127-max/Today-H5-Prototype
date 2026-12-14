// 任务工作记忆读口（W2，2026-12-14，只读）：GET /api/tomorrow/tasks/:id/work
// 聚合 任务 + 项目 + 材料(产物) + 相关记忆 + 过程 + 后台任务 + 审核/追溯入口。
// owner 隔离：ownerSession 鉴权（账号模式 cookie / demo x-p5-session）；不存在或他人任务 → 404（不泄漏）。
// 只读：不写库、不调模型、不新增写路径。字段契约见 docs/plan/2026-12-14-work-aggregate-contract.md。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { getTaskWork } from '@/server/tomorrow/application/workMemory';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  try {
    const { taskId } = await params;
    const q = new URL(request.url).searchParams;
    const result = getTaskWork(session.actor, String(taskId || ''), { limit: q.get('limit') });
    return Response.json(result.body, { status: result.status, headers: session.headers });
  } catch {
    return Response.json(errorBody('work.storage_error', '工作记忆暂时读不了，请重试'), { status: 503, headers: session.headers });
  }
}
