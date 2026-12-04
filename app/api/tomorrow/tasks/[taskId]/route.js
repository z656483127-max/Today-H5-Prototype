import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { getTaskDetail, changeTaskDisposition } from '@/server/tomorrow/application/tasks';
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
  const { body, status } = await changeTaskDisposition(session.actor, String(taskId || ''), action);
  return NextResponse.json(body, { status });
}
