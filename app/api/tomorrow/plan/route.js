import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { preview } from '@/server/tomorrow/planService';

export const dynamic = 'force-dynamic';

// 批次A：整理预览（不落库）
export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'demo.invalid_json' }, { status: 400 }); }
  const r = preview(body.text);
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: r.error }, { status: 400 });
  return NextResponse.json({ object: 'draft', data: r.draft });
}
