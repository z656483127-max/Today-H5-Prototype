import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { previewPlan } from '@/server/tomorrow/application/plans';
import { resolveCardReference } from '@/server/tomorrow/application/cardActions';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const result = await previewPlan(session.actor, parsed.body, request.signal);
  // ② 卡片对话上下文注入协议：下一句话引用「（任务 xxx）」时，解析并挂上卡片上下文
  // （taskId / 权威 taskVersion / 原卡片 kind+summary / 是否过期）；无引用文本不改变响应形状。
  const reference = await resolveCardReference(session.actor,
    typeof parsed.body?.text === 'string' ? parsed.body.text : '',
    request.headers.get('x-tomorrow-state'));
  const body = { ...(result.body ?? {}) };
  if (reference.referenced) {
    body.cardReference = reference.ok
      ? reference.reference
      : { taskId: reference.taskId ?? null, unavailable: true, code: reference.code, message: reference.message };
  }
  return Response.json(body, { status: result.status, headers: result.status === 200 ? session.headers : undefined });
}
