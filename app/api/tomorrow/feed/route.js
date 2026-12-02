import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { readTodayFeed } from '@/server/tomorrow/application/feed';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const result = await readTodayFeed(v.actor, request.headers.get('x-tomorrow-state'), {});
  return NextResponse.json(result.body, { status: result.status });
}
