import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';

export const dynamic = 'force-dynamic';

// 批次B：任务呈现状态列表（供用户入口查看/恢复禁提与稍后）——OWN 规则版。
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const fb = defaultFeedbackStore();
  return NextResponse.json({ object: 'list', items: fb.listTaskStates({ actor: v.actor }) });
}
