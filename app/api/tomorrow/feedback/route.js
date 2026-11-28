import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { store } from '@/server/store';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// 批次B：显式反馈（not_interested/dismiss），只作用于对应 taskId 或 theme，可撤回。
// OWN 规则版，非 user_state。撤回=删除该 feedback 记录，不影响其他任务/主题。
// H3 影子回流：not_interested + taskId 时，服务端从任务文本派生主题（客户端不传、不信任 body.theme），
// 使下一次同主题判断的影子层能命中（口径 EXP-H3）。
// W3-A：POST 写端点接每 actor 每端点限流（401/403/429 由 ownerWriteSession 统一返回）。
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
  if (body.taskId) {
    const task = store.tasks.get(body.taskId);
    if (!task) return NextResponse.json({ object:'error', code:'demo.not_found', message:'任务不存在' }, { status:404 });
    // Task feedback always uses the persisted task, even if a client supplies a theme.
    theme = body.kind === 'not_interested' ? topicKey(topicTextOfTask(task)) : null;
  }
  const fb = defaultFeedbackStore();
  const r = fb.recordFeedback({ taskId: body.taskId, theme, kind: body.kind, actor: session.actor });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code === 'conflict' ? 'demo.conflict' : 'demo.invalid_input', message: r.message }, { status: r.code === 'conflict' ? 409 : 400 });
  return NextResponse.json({ object: 'feedback', feedback: r.feedback, created: true });
}
