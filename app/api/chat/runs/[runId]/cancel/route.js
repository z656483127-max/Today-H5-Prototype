// E1 断线续传：POST /api/chat/runs/<turnId>/cancel —— 显式「停止生成」（断线不再等于停止）。只能停本人的。
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerWriteSession } from '../../../../../../server/tomorrow/ownerRead.js';
import { cancelRun } from '../../../../../../server/tomorrow/application/chatRuns.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request, context = {}, deps = {}) {
  const session = (deps.ownerWriteSession ?? ownerWriteSession)(request);
  if (!session.ok) return session.response;
  const params = await (context.params || {});
  const runId = String(params.runId || '');
  const r = (deps.cancel ?? cancelRun)(session.actor, runId);
  if (!r.ok) return Response.json({ object: 'error', code: r.code, message: '这一轮已经结束或不存在' }, { status: 404, headers: session.headers });
  return Response.json({ object: 'runCancel', ok: true, runId, already: r.already === true }, { headers: session.headers });
}
