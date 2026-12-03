// 聊天入口按账号鉴权，将轮次事件编码为 SSE。
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { beginChat } from '@/server/tomorrow/application/chat.js';
import { renderDocument } from '@/server/tomorrow/documents/service.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req) {
  const session = ownerSession(req);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(req);
  if (!parsed.ok) return Response.json({ ok: false, ...parsed.error }, { status: parsed.status, headers: session.headers });
  const failure = (code, message, status) => Response.json(
    { ok: false, object: 'error', code, message }, { status, headers: session.headers },
  );
  const { text, turnId, conversationId, noTools, thinking } = parsed.body;
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
    return failure('demo.invalid_input', 'text 需为1–2000字的非空文本', 400);
  }
  if (turnId !== undefined && (typeof turnId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(turnId))) {
    return failure('messages.invalid_input', '轮次编号不合法', 400);
  }

  const abort = new AbortController();
  const signal = AbortSignal.any([req.signal, abort.signal]);
  // 文档生成属 L4（documents service）：由入口（L5）注入给工具层，避免 L1/L2 跨级 import。
  const toolContext = {
    // 技能（skills）执行器需要 owner 作用域：每日复盘要读“这个人当天”的任务与记忆。
    // 其余工具忽略该字段；这里只加数据，不改既有工具行为。
    actor: session.actor,
    generateDocument: (input) => renderDocument(input),
    // task_create 工具写正式任务存储（owner 域 SQLite/JSON），不能写 legacy store——
    // 否则回复说「建好了」但任务页读不到（两套存储不通）。
    createTask: async (input) => {
      try {
        const { storeForOwner } = await import('@/server/tomorrow/application/persistence');
        const store = storeForOwner(session.actor);
        const title = String((input && input.title) || '未命名任务').slice(0, 120);
        /* P0 修复（GAP 实测）：sqlite 的 tasks.create 要 id/name，只传 title 会报
           "Provided value cannot be bound to SQLite parameter 1"。三个键都给，兼容两种 schema。 */
        const taskId = 'task-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
        const task = store.tasks.create({
          id: taskId,
          taskId: taskId,
          name: title,
          title: title,
          status: 'queued',
          taskType: 'plan',
          dueAt: (input && input.dueAt) || null,
          source: 'tool',
          createdAt: new Date().toISOString(),
        });
        return { ok: true, task };
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) };
      }
    },
    generateVisual: async (input) => {
      try {
        const { renderVisualHtml, visualFileName } = await import('@/server/tomorrow/documents/htmlVisual.js');
        const { mkdir, writeFile } = await import('node:fs/promises');
        const path = await import('node:path');
        const html = renderVisualHtml(input || {});
        const filename = visualFileName(input && input.title);
        const dir = path.join(process.cwd(), 'public', 'downloads');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, filename), html, 'utf8');
        return { ok: true, filename, url: '/downloads/' + filename, size: Buffer.byteLength(html, 'utf8') };
      } catch (e) {
        return { ok: false, code: 'visual.render_failed', message: String((e && e.message) || e) };
      }
    },
  };
  const turn = beginChat({ actor: session.actor, text: text.trim(), turnId, conversationId, noTools: noTools === true, signal, thinking: thinking === false ? false : undefined }, toolContext);
  if (!turn.ok) return failure(turn.code, turn.message, turn.status);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        await turn.run((event, data) => {
          controller.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'));
        });
      } finally {
        try { controller.close(); } catch { /* The reader disconnected. */ }
      }
    },
    cancel() { abort.abort(); },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      Vary: 'x-p5-session',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
