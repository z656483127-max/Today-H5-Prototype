// 工作审核/追溯读口（W2，2026-12-14，只读）：GET /api/tomorrow/work/trace?taskId=&projectId=&artifactId=&limit=
// 一条可追溯链：产物 → 模板/来源 → 文档版本 → 任务动作 → 后台任务 → 运行/审核（runLedger、verifier、quality 摘要）。
// taskId 也可传本人的后台任务 id（at-*）追溯其审核记录；找不到/越权 → 404；缺锚点/limit 非法 → 400。
// owner 隔离：ownerSession 鉴权。只读：不写库、不调模型。字段契约见 docs/plan/2026-12-14-work-aggregate-contract.md。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { getWorkTrace } from '@/server/tomorrow/application/workMemory';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  try {
    const q = new URL(request.url).searchParams;
    const result = getWorkTrace(session.actor, {
      taskId: q.get('taskId'),
      projectId: q.get('projectId'),
      artifactId: q.get('artifactId'),
      limit: q.get('limit'),
    });
    return Response.json(result.body, { status: result.status, headers: session.headers });
  } catch {
    return Response.json(errorBody('work.storage_error', '工作记忆暂时读不了，请重试'), { status: 503, headers: session.headers });
  }
}
