import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

export const dynamic = 'force-dynamic';

// 批次B：任务呈现状态列表（供用户入口查看/恢复禁提与稍后）——OWN 规则版。
// 泳道F 禁忌读口：除向后兼容的 items 全量列表外，显式给出 muted / deferred 两个读口
// （taskId/state/deferredUntil），供 muse 禁忌区与「我的·不再提醒」直接消费；
// 状态归一（deferred 到期→pending）由 server/tomorrow/feedback.js listTaskStates 负责，本路由不改语义。
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const fb = defaultFeedbackStore();
  const items = fb.listTaskStates({ actor: v.actor });
  const project = (x) => ({ taskId: x.taskId, state: x.state, deferredUntil: x.deferredUntil || null });
  const muted = items.filter((x) => x.state === 'muted').map(project);
  const deferred = items.filter((x) => x.state === 'deferred').map(project);
  return NextResponse.json({ object: 'list', items, muted, deferred, counts: { muted: muted.length, deferred: deferred.length } });
}
