import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
// 已读回写端点：sw notificationclick → POST {endpoint} → 按 endpoint 反查 actor → bump readToday
// 无会话（sw 上下文没有 session token）：按 endpoint 定位，不暴露其他数据。
import { markRead } from '@/server/tomorrow/pushGuardian';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request) {
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
  if (!endpoint) return Response.json(errorBody('demo.invalid_input', 'endpoint required'), { status: 400 });
  const r = markRead({ endpoint });
  if (!r.ok) return Response.json(errorBody('demo.not_found', r.error), { status: 404 });
  return Response.json({ object: 'push-read', readToday: r.readToday });
}
