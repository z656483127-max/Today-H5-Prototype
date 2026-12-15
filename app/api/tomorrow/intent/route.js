// 输入框分流（cc 2026-12-06，DSH 代码审计 ②；DSH 2026-12-08 P0-4）：前端只问"进任务草案还是进聊天"。
// 判断口径只在服务端一处：composerRoute 定 plan/chat；聊天层 routeIntent 的 task 判定直接复用同一结果
// （intentRouter.js routeIntent 内 `task = composerRoute(s).route === 'plan'`）——响应里同时带上聊天层
// 判定（intent/decision/target），前端/语音桥据此可观测"输入框与聊天层是同一判断"。
// 纯判定、不读写任何存储；仍走会话门与限流（不给匿名调用开口子）。
import { NextResponse } from 'next/server';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { composerRoute, routeIntent, isDirectReminderRequest, isDirectTaskRequest } from '@/server/tomorrow/intentRouter';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const text = typeof parsed.body.text === 'string' ? parsed.body.text : '';
  const route = composerRoute(text);
  const intent = routeIntent(text);
  return NextResponse.json({
    object: 'composer-route', ...route, direct: isDirectReminderRequest(text) || isDirectTaskRequest(text),
    chat: { intent: intent.intent, decision: intent.decision, target: intent.target, reasonCode: intent.reasonCode },
  }, { headers: session.headers });
}
