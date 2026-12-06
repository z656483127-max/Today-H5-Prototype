import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { getTaskDetail, changeTaskDisposition, changeTaskDueAt, deleteTask } from '@/server/tomorrow/application/tasks';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  const { taskId } = await params;
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json(errorBody(g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), g.error), { status: g.status });
  const result=await getTaskDetail(v.actor,String(taskId||''),request.headers.get('x-tomorrow-state'));
  return NextResponse.json(result.body,{status:result.status,headers:{'Cache-Control':'private, no-store'}});

}

export async function POST(request, { params }) {
  const { taskId } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const action = typeof parsed.body.action === 'string' ? parsed.body.action.trim() : '';
  // ③ 任务页「改时间」：dueAt 更新走版本 CAS（expectedVersion），不落处置状态机
  if (action === 'reschedule') {
    const { body, status } = changeTaskDueAt(session.actor, String(taskId || ''), {
      dueAt: parsed.body.dueAt,
      expectedVersion: parsed.body.expectedVersion,
    });
    return NextResponse.json(body, { status, headers: session.headers });
  }
  // ② 处置（cancel 等）也可带 expectedVersion：真正的并发保护是 store 原子 CAS，
  // 客户端带版本时额外校验（陈旧 → 409 demo.version_conflict），不带也不影响原子性。
  const { body, status } = await changeTaskDisposition(session.actor, String(taskId || ''), action, {
    expectedVersion: parsed.body.expectedVersion,
  });
  return NextResponse.json(body, { status, headers: session.headers });
}

// ③ 任务页「删除」：DELETE 最小实现（软删/级联清理不在本口，见 application/tasks.js deleteTask 注释）
export async function DELETE(request, { params }) {
  const { taskId } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const { body, status } = deleteTask(session.actor, String(taskId || ''));
  return NextResponse.json(body, { status, headers: session.headers });
}
