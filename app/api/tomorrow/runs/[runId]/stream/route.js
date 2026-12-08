import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { readbackRun } from '@/server/tomorrow/runService';
import { streamRun, sseEncode } from '@/server/tomorrow/runStream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// TM2 规则版流式协议（非真实模型）：SSE 事件流 run.started → run.chunk×N → run.done。
// 取消（POST /runs/[runId] {action:'cancel'}）后流在下一个 chunk 前停止产出；
// 消费端断连时停止写入，已累积内容与状态可经 GET /runs/[runId] 读回续接。
export async function GET(request, { params }) {
  const { runId } = await params;
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const store = storeForOwner(v.actor);
  const run = store.runs.get(String(runId || ''));
  if (!run) return NextResponse.json({ object: 'error', code: 'demo.not_found', message: 'run not found' }, { status: 404 });
  // Codex P1：SSE 逐对象归属——不得读取他人 Run 的流
  if (run.actor !== v.actor) return NextResponse.json({ object: 'error', code: 'demo.forbidden', message: 'not run owner' }, { status: 403 });
  if (run.status === 'cancelled') return NextResponse.json({ object: 'error', code: 'demo.conflict', message: 'run cancelled' }, { status: 409 });
  const preview=readbackRun(store,{runId:run.id,actor:v.actor});
  if(!preview.ok)return NextResponse.json({object:'error',message:preview.error},{status:preview.status||500});
  const draft=preview.draft;
  const requested=new URL(request.url).searchParams.get('draftVersion');
  if(requested!==null&&(!Number.isInteger(Number(requested))||Number(requested)!==run.draftVersion))return NextResponse.json({object:'error',message:'草案版本已变化'},{status:409});

  const afterChunk = Number(new URL(request.url).searchParams.get('afterChunk') || 0);
  if (!Number.isSafeInteger(afterChunk) || afterChunk < 0) return NextResponse.json({ object: 'error', message: 'afterChunk 必须是非负整数' }, { status: 400 });

  const encoder = new TextEncoder();
  const consumer = new AbortController();
  const signal = AbortSignal.any([request.signal, consumer.signal]);
  const stream = new ReadableStream({
    cancel() { consumer.abort(); },
    async start(controller) {
      const send = (ev) => controller.enqueue(encoder.encode(sseEncode(ev)));
      try {
        for await (const ev of streamRun(run, { draft, delayMs: 40, signal, afterChunk, isCurrent:()=>{const current=store.runs.get(run.id);return current?.draftVersion===run.draftVersion&&current.status!=='cancelled';} })) {
          send(ev);
        }
      } catch (e) {
        // 消费端断连或写入失败：停止产出（已累积内容仍可读回）
        try {
          send({ type: 'run.done', runId: run.id, error: { object: 'error', code: 'storage_error', message: String((e && e.message) || e) } });
        } catch (_) {
          /* 流已关闭，忽略 */
        }
      } finally {
        try {
          controller.close();
        } catch (_) {
          /* 已关闭，忽略 */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
