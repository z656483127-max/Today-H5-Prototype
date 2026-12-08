import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { loadProposal, decide } from '@/server/p5/proposalService';
import { store } from '@/server/tomorrow/application/persistence';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
export const dynamic = 'force-dynamic';
// W3 闭环：批准/拒绝（OWN 模拟执行）；需 x-p5-session；权限与载荷绑定在服务层
export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  if (!v.ok) return NextResponse.json({ object: 'error', code: 'p5.unauthorized', message: v.error }, { status: 401 });
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  const proposal = loadProposal(body.proposalId);
  if (!proposal) return NextResponse.json({ object: 'error', code: 'p5.proposal_not_found', synthetic: true }, { status: 404 });
  const r = decide({ operationId: body.operationId, proposalId: body.proposalId, actor: v.actor, decision: body.decision, reason: body.reason, proposal, taskStore: store });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'p5.decide_failed', message: r.error, synthetic: true }, { status: 409 });
  return NextResponse.json({ object: 'decision', data: { decision: r.decision, executed: !!r.executed, task: r.task || null, duplicate: !!r.duplicate } });
}