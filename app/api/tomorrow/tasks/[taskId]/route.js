import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { applyDisposition } from '@/server/tomorrow/taskDisposition';
import { recoverPlan } from '@/server/tomorrow/planService';
import { projectTask } from '@/server/tomorrow/taskProjection';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// W2-B：错误信封统一——所有错误分支走 errorBody({object:'error', code, message})；状态码不变。
function err(code, message, status) {
  return NextResponse.json(errorBody(code, message), { status });
}

export async function GET(request, { params }) {
  const { taskId } = await params;
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return err(g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), g.error, g.status);
  const task = storeForOwner(v.actor).tasks.get(String(taskId || ''));
  if (!task) return err('demo.not_found', '任务不存在', 404);
  return NextResponse.json({ object: 'task', task: projectTask(task) });
}

export async function POST(request, { params }) {
  const { taskId } = await params;
  // W4-V 交叉验证缺口：处置/recover 为写端点，接 ownerWriteSession 限流（401/403 优先，429 每 actor×method+path）
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const v = session.actor;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const store = storeForOwner(v);
  const { body } = parsed;
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (action === 'recover') {
    // 断点恢复：任务因进程在 Worker 认领前退出而停留 queued → 原子认领继续原任务；未知 → 对账
    const r = await recoverPlan({ taskId: String(taskId || ''), taskStore: store, actor: v });
    if (!r.ok) {
      return err(
        r.status === 404 ? 'demo.not_found' : r.conflict ? 'demo.conflict' : r.status === 'needs_reconciliation' ? 'demo.reconciliation_required' : 'demo.storage_error',
        r.error || '失败',
        r.status === 404 ? 404 : 409,
      );
    }
    return NextResponse.json({ object: 'task', task: projectTask(r.task), recovered: r.recovered, executed: r.executed, duplicate: r.duplicate, action });
  }
  const r = applyDisposition(store, String(taskId || ''), action);
  if (r.status !== 200) return err(r.status === 404 ? 'demo.not_found' : r.status === 400 ? 'demo.invalid_action' : r.status === 409 ? 'demo.illegal_transition' : 'demo.storage_error', r.error || '失败', r.status);
  return NextResponse.json({ object: 'task', task: projectTask(r.task), unchanged: r.unchanged, action });
}
