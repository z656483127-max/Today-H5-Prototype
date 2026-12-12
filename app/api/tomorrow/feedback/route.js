import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { validNewFeedbackId } from '@/server/tomorrow/feedbackId';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { saveFeedback, withdrawFeedback } from '@/server/tomorrow/application/feedback';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const feedbackId = body.id === undefined ? body.feedbackId : body.id;
  if ((feedbackId !== undefined && !validNewFeedbackId(feedbackId)) ||
      (body.id !== undefined && body.feedbackId !== undefined && body.id !== body.feedbackId)) {
    return NextResponse.json(errorBody('demo.invalid_input', '反馈 ID 无效、超过 128 个字符或两个 ID 不一致'), { status: 400, headers: session.headers });
  }
  if (body.taskId !== undefined && (typeof body.taskId !== 'string' || !body.taskId.trim())) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'taskId非法' }, { status: 400 });
  }
  const result = saveFeedback(session.actor, body, feedbackId);
  // 动力学事件（R2 反馈学习流入 + B1 刹车信号）必须在「写入成功且确为新增记录」之后发布：
  //   · 404/400/409/503 等失败路径（写未落盘）不得产生任何学习/刹车信号；
  //   · 重复提交同一 feedbackId（409 conflict，或 reaction 重复的 created:false）不得重复计数。
  if (result.status === 200 && result.body?.created === true) {
    try {
      const { emit, EVENTS } = await import('@/server/tomorrow/dynamics/publish');
      await emit(EVENTS.FEEDBACK_GIVEN, { actor: session.actor, kind: String(body.kind || ''), taskId: body.taskId || null, at: Date.now() });
      if (['not_interested', 'dismiss'].includes(String(body.kind || ''))) {
        await emit(EVENTS.CARD_DISPOSITIONED, { actor: session.actor, decision: String(body.kind), at: Date.now() });
      }
    } catch (_) { /* 不影响反馈写入 */ }
  }
  return NextResponse.json(result.body, { status: result.status });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const receipt = request.headers.get('x-tomorrow-withdrawal-receipt') === '1';
  const result = withdrawFeedback(session.actor, parsed.body.id, receipt);
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
