import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

export const dynamic = 'force-dynamic';

// 批次B：显式反馈（not_interested/dismiss），只作用于对应 taskId 或 theme，可撤回。
// OWN 规则版，非 user_state。撤回=删除该 feedback 记录，不影响其他任务/主题。
export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'demo.invalid_json' }, { status: 400 }); }
  const fb = defaultFeedbackStore();
  const r = fb.recordFeedback({ taskId: body.taskId, theme: body.theme, kind: body.kind, actor: v.actor });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code === 'conflict' ? 'demo.conflict' : 'demo.invalid_input', message: r.message }, { status: r.code === 'conflict' ? 409 : 400 });
  return NextResponse.json({ object: 'feedback', feedback: r.feedback, created: true });
}
