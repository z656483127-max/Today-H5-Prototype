import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const limit = Math.max(1, Math.min(50, Number(new URL(request.url).searchParams.get('limit')) || 20));
  return NextResponse.json({ object: 'list', items: store.tasks.list({ limit }) });
}
