import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { defaultFeedbackStore, pickFeedbackAxes } from '@/server/tomorrow/feedback';
import { topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { recordFeedbackSaved } from '@/server/tomorrow/events/ingest';

export const dynamic = 'force-dynamic';

// 统一反馈模型（2026-11-30 修反馈信道断链）：
//   卡片反馈：not_interested / dismiss（锚 taskId 或 theme，可撤回）
//   消息反馈：rating（up/down + reasons + comment，锚 msgId）/ reaction（emoji + by，锚 msgId）
// 全部可撤回（DELETE /feedback/{id}）。之前只认 not_interested/dismiss → 消息反馈全被 400 丢弃，
// 判断/记忆/照见吃不到用户对 AI 的评价（宪法违例：独立信道断了）。
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object:'error', code:'demo.invalid_input', message:'请求必须为对象' }, { status:400 });
  }
  if (body.taskId !== undefined && (typeof body.taskId !== 'string' || !body.taskId.trim())) {
    return NextResponse.json({ object:'error', code:'demo.invalid_input', message:'taskId非法' }, { status:400 });
  }
  let theme = typeof body.theme === 'string' && body.theme ? body.theme : null;
  let qualityTopic = null;
  if (body.taskId) {
    const task = storeForOwner(session.actor).tasks.get(body.taskId);
    if (!task) return NextResponse.json({ object:'error', code:'demo.not_found', message:'任务不存在' }, { status:404 });
    // Task feedback always uses the persisted task, even if a client supplies a theme.
    qualityTopic = topicKey(topicTextOfTask(task));
    theme = body.kind === 'not_interested' ? qualityTopic : null;
  }
  const fb = defaultFeedbackStore();
  const r = fb.recordFeedback({
    feedbackId: typeof body.id === 'string' && body.id ? body.id : null,
    taskId: body.taskId || null,
    theme,
    kind: body.kind,
    reasonCode: body.reasonCode,
    actor: session.actor,
    msgId: typeof body.msgId === 'string' ? body.msgId : null,
    target: typeof body.target === 'string' ? body.target : null,
    rating: body.rating,
    reasons: body.reasons,
    qualityTags: body.qualityTags,
    qualityTopic,
    emoji: body.emoji,
    reactionCode: body.reactionCode,
    conversationId: body.conversationId,
    by: body.by,
    comment: body.comment,
    ...pickFeedbackAxes(body),
  }, { project: recordFeedbackSaved, quality: body.quality });
  if (!r.ok) {
    const status = r.code === 'conflict' ? 409 : r.code === 'storage_error' ? 503 : 400;
    const code = status === 409 ? 'demo.conflict' : status === 503 ? 'store.unavailable' : 'demo.invalid_input';
    return NextResponse.json({ ok: false, object: 'error', code, message: r.message, ...(r.feedbackId ? { feedbackId: r.feedbackId } : {}) }, { status });
  }
  const qc = fb.qualityCounts({ actor: session.actor });
  return NextResponse.json({ object: 'feedback', feedback: r.feedback, created: r.created, qualityCounts: qc.ok ? qc.counts : null });
}
