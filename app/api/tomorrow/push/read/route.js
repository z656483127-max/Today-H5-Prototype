import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
// 已读回写：新通知同时核对当前会话、收件人和设备；旧演示通知只接受唯一归属设备。
import { markRead } from '@/server/tomorrow/pushGuardian';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok && (session.response.status !== 401 || process.env.TOMORROW_AUTHN_ENABLED === '1')) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
  if (!endpoint) return Response.json(errorBody('demo.invalid_input', 'endpoint required'), { status: 400 });
  if (!session.ok && body.recipient !== undefined) return session.response;
  const r = markRead({ actor: session.actor, endpoint, recipient: body.recipient });
  if (!r.ok) return Response.json(errorBody('demo.not_found', r.error), { status: 404 });
  return Response.json({ object: 'push-read', readToday: r.readToday }, { headers: session.headers });
}
