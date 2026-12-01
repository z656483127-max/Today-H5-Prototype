import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { projectTask } from '@/server/tomorrow/taskProjection';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const limit = Math.max(1, Math.min(50, Number(new URL(request.url).searchParams.get('limit')) || 20));
  return NextResponse.json({ object: 'list', items: storeForOwner(v.actor).tasks.list({ limit }).map(projectTask) });
}
