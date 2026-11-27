import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { executePlan } from '@/server/tomorrow/planService';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

// 批次A：确认→派发真实本地 handler（幂等），拒绝→不建任务
export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'demo.invalid_json' }, { status: 400 }); }
  if (body.decision !== undefined && body.decision !== 'approved' && body.decision !== 'rejected') {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_decision', message: 'decision 仅 approved/rejected' }, { status: 400 });
  }
  const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
  const text = String(body.text || '').trim();
  const operationId = String(body.operationId || '').trim();
  if (!text || !operationId) return NextResponse.json({ object: 'error', code: 'demo.invalid_request', message: 'text/operationId 必填' }, { status: 400 });
  if (decision === 'rejected') {
    return NextResponse.json({ object: 'decision', decision: 'rejected', executed: false });
  }
  const r = await executePlan({ text, operationId, taskStore: store, actor: v.actor });
  if (r.conflict) return NextResponse.json({ object: 'error', code: 'demo.conflict', message: r.error, synthetic: true }, { status: 409 });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.status === 'needs_reconciliation' ? 'demo.reconciliation_required' : 'demo.execute_failed', message: r.error || '执行失败', status: r.status, receiptStatus: r.receiptStatus }, { status: 500 });
  return NextResponse.json({ object: 'task', taskId: r.task.id, task: r.task, duplicate: !!r.duplicate, executed: r.executed, mode: 'rule' });
}
