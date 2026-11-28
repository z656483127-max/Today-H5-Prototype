import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { applyDisposition } from '@/server/tomorrow/taskDisposition';
import { recoverPlan } from '@/server/tomorrow/planService';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

function err(code, message, status) {
  return NextResponse.json({ object: 'error', code, message }, { status });
}

export async function GET(request, { params }) {
  const { taskId } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return err(g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', g.error, g.status);
  const task = store.tasks.get(String(taskId || ''));
  if (!task) return err('demo.not_found', '任务不存在', 404);
  return NextResponse.json({ object: 'task', task });
}

export async function POST(request, { params }) {
  const { taskId } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return err(g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', g.error, g.status);
  let body = {};
  try { body = await request.json(); } catch (e) { return err('demo.invalid_json', '无效 JSON', 400); }
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (action === 'recover') {
    // 断点恢复：任务因进程在 Worker 认领前退出而停留 queued → 原子认领继续原任务；未知 → 对账
    const r = await recoverPlan({ taskId: String(taskId || ''), taskStore: store, actor: v.actor });
    if (!r.ok) {
      return err(
        r.status === 404 ? 'demo.not_found' : r.conflict ? 'demo.conflict' : r.status === 'needs_reconciliation' ? 'demo.reconciliation_required' : 'demo.storage_error',
        r.error || '失败',
        r.status === 404 ? 404 : 409,
      );
    }
    return NextResponse.json({ object: 'task', task: r.task, recovered: r.recovered, executed: r.executed, duplicate: r.duplicate, action });
  }
  const r = applyDisposition(store, String(taskId || ''), action);
  if (r.status !== 200) return err(r.status === 404 ? 'demo.not_found' : r.status === 400 ? 'demo.invalid_action' : r.status === 409 ? 'demo.illegal_transition' : 'demo.storage_error', r.error || '失败', r.status);
  return NextResponse.json({ object: 'task', task: r.task, unchanged: r.unchanged, action });
}
