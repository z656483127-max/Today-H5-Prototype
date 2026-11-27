import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { deletePref } from '@/server/tomorrow/preferences';

export const dynamic = 'force-dynamic';

export async function DELETE(request, { params }) {
  const { id } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const r = deletePref(store, { id: String(id || ''), actor: v.actor });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.status === 404 ? 'demo.not_found' : 'demo.invalid_input', message: r.error }, { status: r.status || 400 });
  return NextResponse.json({ object: 'preference', removed: true });
}
