import { NextResponse } from 'next/server';
import { queueDemoPayload } from '@/server/p5/api';
import { verifySession } from '@/server/p5/auth';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifySession(request.headers.get('x-p5-session') || undefined);
  if (!v.ok) return NextResponse.json({ object: 'error', code: 'p5.unauthorized', message: v.error }, { status: 401 });
  return NextResponse.json(queueDemoPayload({ actor: v.actor }));
}