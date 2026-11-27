import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

export const dynamic = 'force-dynamic';

// 批次B：任务呈现状态（deferred 稍后 / muted 禁提 / pending 恢复）——OWN 规则版，非 user_state。
// 作用于今日呈现：muted 不出现；deferred 显示「稍后」并在 24h 到期自动恢复（feed 路由读取）。
// Codex P1：先核 task 存在（未知 task 404，不产生幽灵 taskState），再写状态。
export async function POST(request, { params }) {
  const { taskId } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const tid = String(taskId || '');
  const task = store.tasks.get(tid);
  if (!task) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: 'task not found' }, { status: 404 });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'demo.invalid_json' }, { status: 400 }); }
  const state = String(body.state || '').trim();
  const fb = defaultFeedbackStore();
  let r;
  if (state === 'pending') r = fb.restoreTaskState({ taskId: tid, actor: v.actor });
  else r = fb.setTaskState({ taskId: tid, actor: v.actor, state });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: r.message }, { status: 400 });
  return NextResponse.json({ object: 'taskState', taskId: tid, state: r.state });
}
