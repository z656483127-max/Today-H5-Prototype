import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

export const dynamic = 'force-dynamic';

// 批次B：任务呈现状态（deferred 稍后 / muted 禁提 / pending 恢复）——OWN 规则版，非 user_state。
// 作用于今日呈现：muted 不出现；deferred 显示「稍后」并在 24h 到期自动恢复（feed 路由读取）。
// Codex P1：先核 task 存在（未知 task 404，不产生幽灵 taskState），再写状态。
// Wave3：写端点接入 ownerWriteSession 限流（401/403 优先，429 按 actor×method+path）。
export async function POST(request, { params }) {
  const { taskId } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const v = session.actor;
  const tid = String(taskId || '');
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const task = storeForOwner(session.actor).tasks.get(tid);
  if (!task) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: 'task not found' }, { status: 404 });
  const { body } = parsed;
  const state = String(body.state || '').trim();
  const fb = defaultFeedbackStore();
  let r;
  if (state === 'pending') r = fb.restoreTaskState({ taskId: tid, actor: v });
  else r = fb.setTaskState({ taskId: tid, actor: v, state });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: r.message }, { status: 400 });
  return NextResponse.json({ object: 'taskState', taskId: tid, state: r.state });
}
