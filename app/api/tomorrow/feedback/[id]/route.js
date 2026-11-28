import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

export const dynamic = 'force-dynamic';

// 批次B：撤回显式反馈（删除该 feedbackId，其他任务/主题不受影响）。
// W3-A：DELETE 写端点接每 actor 每端点限流（401/403/429 由 ownerWriteSession 统一返回）。
export async function DELETE(request, { params }) {
  const { id } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const fb = defaultFeedbackStore();
  const r = fb.revokeFeedback({ feedbackId: String(id || ''), actor: session.actor });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code === 'not_found' ? 'demo.not_found' : r.code === 'forbidden' ? 'demo.forbidden' : 'demo.invalid_input', message: r.message }, { status: r.code === 'not_found' ? 404 : r.code === 'forbidden' ? 403 : 400 });
  return NextResponse.json({ object: 'feedback', removed: true, feedback: r.feedback });
}
