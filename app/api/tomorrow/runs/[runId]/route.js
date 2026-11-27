import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { cancelRun, retryRun, readbackRun } from '@/server/tomorrow/runService';

export const dynamic = 'force-dynamic';

// TM2 刷新恢复：读回 Run 真实状态 + 已累积流式内容 + 草案（断流/刷新后可续接，不从头）。
export async function GET(request, { params }) {
  const { runId } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const readback = readbackRun(store, { runId: String(runId || ''), actor: v.actor });
  if (readback.status === 409 || readback.status === 503) return NextResponse.json({object:'error',code:'memory.unavailable',message:readback.error},{status:readback.status});
  if (readback.status === 403) return NextResponse.json({ object: 'error', code: 'demo.forbidden', message: readback.error }, { status: 403 });
  if (!readback.ok) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: 'run not found' }, { status: 404 });
  const run = readback.run;
  const task = run.taskId ? store.tasks.get(run.taskId) : null;
  return NextResponse.json({ object: 'run', run, draft: readback.draft, task, mode: 'rule', stream: readback.stream });
}

export async function POST(request, { params }) {
  const { runId } = await params;
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'demo.invalid_json' }, { status: 400 }); }
  const action = body.action;
  if (action !== 'cancel' && action !== 'retry') {
    // Codex P2：未知 action 必须 400 且状态不变（不得默认当 cancel）
    return NextResponse.json({ object: 'error', code: 'demo.invalid_action', message: 'action 仅 cancel/retry' }, { status: 400 });
  }
  const r = action === 'retry' ? retryRun(store, { runId: String(runId || ''), actor: v.actor }) : cancelRun(store, { runId: String(runId || ''), actor: v.actor });
  if (r.status === 404) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: r.error }, { status: 404 });
  if (r.status === 403) return NextResponse.json({ object: 'error', code: 'demo.forbidden', message: r.error }, { status: 403 });
  if (r.status === 409) return NextResponse.json({ object: 'error', code: 'demo.conflict', message: r.error }, { status: 409 });
  return NextResponse.json({ object: 'run', run: r.run, action });
}
