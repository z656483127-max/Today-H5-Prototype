import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { confirmRun, cancelRun } from '@/server/tomorrow/runService';

export const dynamic = 'force-dynamic';

// TM2：确认执行 / 拒绝取消。同一 runId 幂等；异载荷在 /plan 受理时 409。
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
  const runId = String(body.runId || '').trim();
  const operationId = String(body.operationId || '').trim();
  if (!runId && !operationId) return NextResponse.json({ object: 'error', code: 'demo.invalid_request', message: 'runId/operationId 必填' }, { status: 400 });
  // 兼容旧客户端：只给 operationId 时按受理记录解析 runId（同一 operationId 稳定）
  const resolvedRunId = runId || (operationId ? (store.runs.getByOperation(operationId) || {}).id : null);
  if (!resolvedRunId) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: 'run not found（请先 /plan 受理）' }, { status: 404 });
  if (decision === 'rejected') {
    const r = cancelRun(store, { runId: resolvedRunId, actor: v.actor });
    if (!r.ok && r.status !== 409) return NextResponse.json({ object: 'error', code: r.status === 404 ? 'demo.not_found' : 'demo.invalid_input', message: r.error }, { status: r.status || 400 });
    return NextResponse.json({ object: 'run', decision: 'rejected', executed: false, run: r.run });
  }
  const r = await confirmRun(store, { runId: resolvedRunId, actor: v.actor });
  if (r.status === 503) return NextResponse.json({object:'error',code:'memory.unavailable',message:r.error},{status:503});
  if (r.status === 404) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: r.error }, { status: 404 });
  if (r.status === 403) return NextResponse.json({ object: 'error', code: 'demo.forbidden', message: r.error }, { status: 403 });
  if (r.status === 409) return NextResponse.json({ object: 'error', code: 'demo.conflict', message: r.error }, { status: 409 });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.execute_failed', message: r.error, runId, receiptStatus: 'unknown' }, { status: 500 });
  return NextResponse.json({ object: 'task', runId, taskId: r.task && r.task.id, task: r.task, run: r.run, duplicate: !!r.duplicate, mode: 'rule' });
}
