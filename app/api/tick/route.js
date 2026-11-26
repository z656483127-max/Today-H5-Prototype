import { NextResponse } from 'next/server';
import { tick } from '@/lib/scheduler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const r = await tick({ force: body.force !== false });
  return NextResponse.json({ ok: true, result: r });
}
