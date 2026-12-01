import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
// G7 打扰感写入口：打断 AI 说话（前端带会话）/ 滑掉通知（sw 带 endpoint）→ interrupted+1
// 无会话模式（sw）：按 endpoint 反查 actor，不暴露其他数据。
import { markInterrupted } from '@/server/tomorrow/pushGuardian';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok && session.response.status !== 401) return session.response;
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.ok ? session.headers : undefined });
  const { body } = parsed;
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
  // 有会话 → 按 actor；无会话（sw）→ 按 endpoint 反查
  const r = session.ok
    ? markInterrupted({ actor: session.actor })
    : (endpoint ? markInterrupted({ endpoint }) : { ok: false, error: 'endpoint required' });
  if (!r.ok) return Response.json(errorBody('demo.not_found', r.error), { status: 404 });
  return Response.json({ object: 'push-interrupted', interrupted: r.interrupted }, { headers: session.ok ? session.headers : undefined });
}
