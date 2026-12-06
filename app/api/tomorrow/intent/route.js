// 输入框分流（cc 2026-12-06，DSH 代码审计 ②）：前端只问"进任务草案还是进聊天"，判断口径只在服务端 composerRoute 一处。
// 纯判定、不读写任何存储；仍走会话门与限流（不给匿名调用开口子）。
import { NextResponse } from 'next/server';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { composerRoute } from '@/server/tomorrow/intentRouter';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const text = typeof parsed.body.text === 'string' ? parsed.body.text : '';
  return NextResponse.json({ object: 'composer-route', ...composerRoute(text) }, { headers: session.headers });
}
