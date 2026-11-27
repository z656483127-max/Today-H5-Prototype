import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { cancelRun, retryRun } from '@/server/tomorrow/runService';
import { generateChecklist } from '@/server/tomorrow/rules';

export const dynamic = 'force-dynamic';

// TM2 刷新恢复：读回 Run 真实状态（含草案再生成，供断流/刷新后继续确认）。
export async function GET(request, { params }) {
  const { runId } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const run = store.runs.get(String(runId || ''));
  if (!run) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: 'run not found' }, { status: 404 });
  let draft = null;
  if (run.status === 'previewing' || run.status === 'failed') {
    const gen = generateChecklist(run.text);
    if (gen.ok) draft = gen.draft;
  }
  const task = run.taskId ? store.tasks.get(run.taskId) : null;
  return NextResponse.json({ object: 'run', run, draft, task, mode: 'rule' });
}

export async function POST(request, { params }) {
  const { runId } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'demo.invalid_json' }, { status: 400 }); }
  const action = body.action === 'retry' ? 'retry' : 'cancel';
  const r = action === 'retry' ? retryRun(store, { runId: String(runId || ''), actor: v.actor }) : cancelRun(store, { runId: String(runId || ''), actor: v.actor });
  if (r.status === 404) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: r.error }, { status: 404 });
  if (r.status === 403) return NextResponse.json({ object: 'error', code: 'demo.forbidden', message: r.error }, { status: 403 });
  if (r.status === 409) return NextResponse.json({ object: 'error', code: 'demo.conflict', message: r.error }, { status: 409 });
  return NextResponse.json({ object: 'run', run: r.run, action });
}
