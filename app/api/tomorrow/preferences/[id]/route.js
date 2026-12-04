import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { deletePref } from '@/server/tomorrow/application/preferences';

export const dynamic = 'force-dynamic';

// W3-A：DELETE 写端点接每 actor 每端点限流（401/403/429 由 ownerWriteSession 统一返回）。
export async function DELETE(request, { params }) {
  const { id } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const cas=process.env.MANAGE_BYPASS==='1'?await request.json().catch(()=>({})):{};
  const r = deletePref(storeForOwner(session.actor), { id: String(id || ''), actor: session.actor,expectedVersion:cas.expectedVersion,expectedHash:cas.expectedHash,operationId:cas.operationId });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code || (r.status === 404 ? 'demo.not_found' : 'demo.invalid_input'), message: r.error }, { status: r.status || 400 });
  return NextResponse.json({ object: 'preference', removed: true });
}
