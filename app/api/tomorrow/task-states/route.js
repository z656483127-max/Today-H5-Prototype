import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { listTaskStates } from '@/server/tomorrow/application/tasks';

export const dynamic = 'force-dynamic';

// 批次B：任务呈现状态列表（供用户入口查看/恢复禁提与稍后）——OWN 规则版。
// 泳道F 禁忌读口：除向后兼容的 items 全量列表外，显式给出 muted / deferred 两个读口
// （taskId/state/deferredUntil），供 muse 禁忌区与「我的·不再提醒」直接消费；
// 状态归一（deferred 到期→pending）由 server/tomorrow/feedback.js listTaskStates 负责，本路由不改语义。
export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  return NextResponse.json(listTaskStates(v.actor));
}
