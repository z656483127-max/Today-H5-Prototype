import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
// G7 打扰感写入口：打断 AI 说话（前端带会话）/ 滑掉通知（sw 带 endpoint）→ interrupted+1
// 滑掉通知同时核对收件人、设备和会话；无会话兼容仅用于单一归属的旧演示通知。
import { markInterrupted } from '@/server/tomorrow/pushGuardian';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok && (session.response.status !== 401 || process.env.TOMORROW_AUTHN_ENABLED === '1')) return session.response;
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.ok ? session.headers : undefined });
  const { body } = parsed;
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
  if (!session.ok && body.recipient !== undefined) return session.response;
  if ((body.recipient !== undefined || body.endpoint !== undefined) && !endpoint)
    return Response.json(errorBody('demo.invalid_input', 'endpoint required'), { status: 400 });
  const r = markInterrupted({ actor: session.actor, endpoint, recipient: body.recipient });
  if (!r.ok) return Response.json(errorBody('demo.not_found', r.error), { status: 404 });
  return Response.json({ object: 'push-interrupted', interrupted: r.interrupted }, { headers: session.ok ? session.headers : undefined });
}
