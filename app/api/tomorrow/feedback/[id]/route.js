import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

export const dynamic = 'force-dynamic';

// 批次B：撤回显式反馈（删除该 feedbackId，其他任务/主题不受影响）。
export async function DELETE(request, { params }) {
  const { id } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const fb = defaultFeedbackStore();
  const r = fb.revokeFeedback({ feedbackId: String(id || ''), actor: v.actor });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code === 'not_found' ? 'demo.not_found' : r.code === 'forbidden' ? 'demo.forbidden' : 'demo.invalid_input', message: r.message }, { status: r.code === 'not_found' ? 404 : r.code === 'forbidden' ? 403 : 400 });
  return NextResponse.json({ object: 'feedback', removed: true, feedback: r.feedback });
}
