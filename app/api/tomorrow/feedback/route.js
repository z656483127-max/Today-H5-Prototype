import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { validNewFeedbackId } from '@/server/tomorrow/feedbackId';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { saveFeedback, withdrawFeedback } from '@/server/tomorrow/application/feedback';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  // 动力学事件：用户反馈 = R2 反馈学习流入 + B1 刹车信号（clone 同步读 body）
  try {
    const text = await request.clone().text().catch(() => '');
    let body = {};
    try { body = JSON.parse(text || '{}'); } catch (_) { body = {}; }
    const { emit, EVENTS } = await import('@/server/tomorrow/dynamics/publish');
    await emit(EVENTS.FEEDBACK_GIVEN, { actor: (session && session.ok && session.actor) || null, kind: String((body && body.kind) || ''), taskId: (body && body.taskId) || null, at: Date.now() });
    if (['not_interested', 'dismiss'].includes(String((body && body.kind) || ''))) {
      await emit(EVENTS.CARD_DISPOSITIONED, { actor: (session && session.ok && session.actor) || null, decision: String(body.kind), at: Date.now() });
    }
  } catch (_) { /* 不影响反馈写入 */ }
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
