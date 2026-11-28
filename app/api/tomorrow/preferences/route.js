import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { listPrefs, upsertPref } from '@/server/tomorrow/preferences';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  return NextResponse.json({ object: 'list', items: listPrefs(store, v.actor) });
}

export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 }); }
  const r = upsertPref(store, { id: typeof body.id === 'string' ? body.id : undefined, text: body.text, actor: v.actor });
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.status === 404 ? 'demo.not_found' : 'demo.invalid_input', message: r.error }, { status: r.status || 400 });
  return NextResponse.json({ object: 'preference', preference: r.preference, created: !!r.created, modified: !!r.modified });
}
