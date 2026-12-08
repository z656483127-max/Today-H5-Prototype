import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { createProposalFromText } from '@/server/p5/proposalService';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
export const dynamic = 'force-dynamic';
// W3 闭环：创建 proposal（OWN）；需 x-p5-session
export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  if (!v.ok) return NextResponse.json({ object: 'error', code: 'p5.unauthorized', message: v.error }, { status: 401 });
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  const r = createProposalFromText({ text: body.text, actor: v.actor, correlationId: body.correlationId });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'p5.invalid', message: r.error || (r.errors || []).join('; '), synthetic: true }, { status: 400 });
  return NextResponse.json({ object: 'proposal', data: r.proposal, duplicate: !!r.duplicate, note: 'OWN 闭环：未批准不存在执行结果' });
}