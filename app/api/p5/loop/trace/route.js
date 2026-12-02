import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { traceOf } from '@/server/p5/proposalService';
import { store } from '@/server/tomorrow/application/persistence';
export const dynamic = 'force-dynamic';
// W3 闭环：correlationId 轨迹（输入→proposal→批准→执行→反馈）
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  if (!v.ok) return NextResponse.json({ object: 'error', code: 'p5.unauthorized', message: v.error }, { status: 401 });
  const url = new URL(request.url);
  const correlationId = url.searchParams.get('correlationId');
  if (!correlationId) return NextResponse.json({ object: 'error', code: 'p5.missing_correlation', synthetic: true }, { status: 400 });
  const t = traceOf(correlationId, store, v.actor);
  if (!t.ok) { const st = /not authorized/.test(t.error || '') ? 403 : 500; return NextResponse.json({ object: 'error', code: st === 403 ? 'p5.forbidden' : 'p5.trace_failed', message: t.error, synthetic: true }, { status: st }); }
  return NextResponse.json({ object: 'trace', data: t });
}