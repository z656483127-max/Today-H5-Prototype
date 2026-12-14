// 例程（定时任务）列表 / 创建入口。
// GET  /api/tomorrow/routines        → 当前账号例程列表
// POST /api/tomorrow/routines        → 创建（schedule 校验失败 400；每账号上限 50）
// 会话与限流统一走 ownerRead（ownerSession/ownerWriteSession），响应信封 {object, ...} / {object:'error', code, message}。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { createRoutine, listRoutines } from '@/server/tomorrow/routines/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const result = listRoutines(session.actor);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
    // P0-1 写侧来源（R7.1，additive）：用户手动经 API 新建的例程 → 真实来源标记 manual（仅写侧字段，不改入参/回执）。
    const result = createRoutine(session.actor, parsed.body, { source: { origin: 'manual', sourceKind: 'manual', sourceBasis: 'user_manual' } });
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
