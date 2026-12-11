// E1 断线续传：GET /api/chat/runs/<turnId>/events?after=<序号>（或 Last-Event-ID 头）
// 先补发 after 之后缓冲的事件，没结束就接着实时推；只能看本人的运行。
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession } from '../../../../../../server/tomorrow/ownerRead.js';
import { resumeRun, sseFrame } from '../../../../../../server/tomorrow/application/chatRuns.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const params = await (context.params || {});
  const runId = String(params.runId || '');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(runId)) return Response.json({ object: 'error', code: 'run.invalid_input', message: '运行编号不合法' }, { status: 400, headers: session.headers });
  const url = new URL(request.url);
  const after = Number(url.searchParams.get('after') ?? request.headers.get('last-event-id') ?? 0) || 0;
  const encoder = new TextEncoder();
  let sub = null;
  let heartbeat = null;
  const stream = new ReadableStream({
    start(controller) {
      const send = (frame) => {
        if (frame === null) { if (heartbeat) clearInterval(heartbeat); try { controller.close(); } catch { /* gone */ } return; }
        try { controller.enqueue(encoder.encode(sseFrame(frame))); } catch { /* gone */ }
      };
      const r = (deps.resume ?? resumeRun)(session.actor, runId, after, send);
      if (!r.ok) {
        try { controller.enqueue(encoder.encode('event: run.unavailable\ndata: ' + JSON.stringify({ code: r.code }) + '\n\n')); controller.close(); } catch { /* gone */ }
        return;
      }
      sub = r;
      for (const f of r.backlog) send(f);
      if (r.done) { send(null); return; }
      const ms = Math.min(Math.max(Number(process.env.SSE_HEARTBEAT_MS) || 15000, 200), 60000);
      heartbeat = setInterval(() => { try { controller.enqueue(encoder.encode('event: heartbeat\ndata: ' + JSON.stringify({ t: Date.now() }) + '\n\n')); } catch { /* gone */ } }, ms);
    },
    cancel() { if (sub) sub.unsubscribe(); if (heartbeat) clearInterval(heartbeat); },
  });
  return new Response(stream, { headers: { ...session.headers, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no' } });
}
