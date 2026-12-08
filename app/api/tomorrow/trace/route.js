// 9 trace 查询：GET /api/tomorrow/trace?operationId=... → 流水链（receipts/attempts/events 三层台账）。
// 只读路由：owner 会话鉴权（同 tasks GET）；无回执 → 404；缺 operationId → 400。
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { traceOperation } from '@/server/tomorrow/application/trace.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const operationId = new URL(request.url).searchParams.get('operationId');
  if (!operationId || !operationId.trim()) {
    return NextResponse.json({ object: 'error', code: 'trace.invalid_operation', message: 'operationId 必填' }, { status: 400 });
  }
  const trace = traceOperation(v.actor, operationId);
  if (!trace) {
    return NextResponse.json({ object: 'error', code: 'trace.not_found', message: '该 operationId 无回执流水' }, { status: 404 });
  }
  return NextResponse.json({ ...trace, object: 'trace' });
}
