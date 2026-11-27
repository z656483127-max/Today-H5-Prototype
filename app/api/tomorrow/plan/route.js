import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { acceptRun, questionsOf } from '@/server/tomorrow/runService';

export const dynamic = 'force-dynamic';

// TM2：用户消息 → Run 受理（幂等受理/异载荷409）→ 预览/补问。
// 返回 runId 与 taskId 候选（同一 operationId 稳定）；未确认不产生任务。
export async function POST(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'demo.invalid_json' }, { status: 400 }); }
  const operationId = String(body.operationId || '').trim();
  const r = acceptRun(store, { text: body.text, operationId, actor: v.actor, memoryRefs:body.memoryRefs });
  if (!r.ok) return NextResponse.json({object:'error',code:'demo.context_or_input',message:r.error},{status:r.status || 500});
  if (r.status === 400) return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: r.error }, { status: 400 });
  if (r.status === 409) return NextResponse.json({ object: 'error', code: 'demo.conflict', message: r.error }, { status: 409 });
  return NextResponse.json({ object: 'run', runId: r.run.id, operationId, run: r.run, draft: r.draft, duplicate: !!r.duplicate, questions: questionsOf(r.draft), mode: 'rule' });
}
