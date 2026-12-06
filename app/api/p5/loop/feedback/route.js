import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { feedbackLoop } from '@/server/p5/proposalService';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
export const dynamic = 'force-dynamic';

// W4：反馈入口（OWN；需 x-p5-session；对象级授权在服务层）
export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  if (!v.ok) return NextResponse.json({ object: 'error', code: 'p5.unauthorized', message: v.error }, { status: 401 });
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  const r = feedbackLoop({ feedbackId: body.feedbackId, proposalId: body.proposalId, kind: body.kind, note: body.note, actor: v.actor });
  if (!r.ok) { const st = /not authorized/.test(r.error || '') ? 403 : 400; return NextResponse.json({ object: 'error', code: st === 403 ? 'p5.forbidden' : 'p5.invalid_feedback', message: r.error || (r.errors || []).join('; '), synthetic: true }, { status: st }); }
  return NextResponse.json({ object: 'feedback', data: { feedbackId: body.feedbackId, policyChanged: r.policyChanged, reason: r.reason } });
}
