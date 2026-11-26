// LEGACY-PROTOTYPE: 原型自有聊天/状态通道（非逆向产物、非云端契约）
// 依赖：components/ChatPanel.jsx；后续接入 /v1/conversations 时替换
import { load, save, uid, now } from '@/lib/store';
import { complete, streamText, hasKey } from '@/lib/llm';
import { systemPrompt } from '@/lib/prompts';
import { TOOLS, executeTool } from '@/lib/tools';
import { extractMemories, heuristicExtract } from '@/lib/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

function sse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function stripToolSyntax(text) {
  return String(text || '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/<\|tool_call\|>[\s\S]*?<\|end_tool_call\|>/gi, '')
    .trim();
}

function chunkText(text) {
  return String(text).match(/[\s\S]{1,8}/g) || [];
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const text = (body.text || '').trim();
  if (!text) return new Response(JSON.stringify({ error: 'empty text' }), { status: 400 });

  const store = load();
  const userMsg = { id: uid('msg'), role: 'user', parts: [{ type: 'text', text }], createdAt: now() };
  store.messages.push(userMsg);
  store.messages = store.messages.slice(-80);

  const heur = heuristicExtract(store, text);
  extractMemories(store, text).catch(() => {}); // LLM 抽取；启发式仅在无 LLM 命中时保留

  const history = store.messages
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n') }));
  const messages = [
    { role: 'system', content: systemPrompt({ settings: store.settings, memories: store.memories, nowText: now() }) },
    ...history,
  ];

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (ev, data) => controller.enqueue(encoder.encode(sse(ev, data)));
      let finalText = '';
      try {
        send('turn.started', { turnId: uid('turn'), hasKey: hasKey(), memories: store.memories.length, mocked: !hasKey() });
        if (heur) send('memory.added', { memory: heur });

        // 1) 工具决策（非流式 + tools）
        let decision = { content: '', toolCalls: [] };
        try {
          decision = await complete({ messages, tools: TOOLS, toolChoice: 'auto', temperature: 0.2 });
        } catch (e) {
          console.error('[chat] decision failed:', e.message);
        }

        const toolNotes = [];
        for (const call of decision.toolCalls || []) {
          const name = call.function?.name;
          let args = {};
          try {
            args = JSON.parse(call.function?.arguments || '{}');
          } catch {}
          send('tool.started', { tool: name, args, risk: 'low', approval: store.settings.autoApproveLow ? 'auto' : 'pending' });
          const result = await executeTool(name, args, { store });
          send('tool.result', { tool: name, ok: result.ok, preview: String(result.text || '').slice(0, 200) });
          toolNotes.push({ name, text: result.text });
        }

        if (toolNotes.length) {
          // 2a) 有工具结果 → 让模型基于结果给最终回答（不再给 tools，防止再次调用）
          const followUp = [
            ...messages,
            { role: 'assistant', content: decision.content || '' },
            {
              role: 'system',
              content: `工具已执行，结果如下（直接基于结果回答用户，禁止输出任何工具调用语法）：\n${toolNotes
                .map((t) => `[${t.name}] ${t.text}`)
                .join('\n')}`,
            },
          ];
          for await (const delta of streamText({ messages: followUp })) {
            const clean = stripToolSyntax(delta);
            if (!clean) continue;
            finalText += clean;
            send('message.delta', { delta: clean });
          }
          // 兜底：如果模型输出被完全过滤
          if (!finalText.trim()) {
            finalText = toolNotes.map((t) => t.text).join('\n');
            for (const c of chunkText(finalText)) send('message.delta', { delta: c });
          }
        } else if (decision.content && stripToolSyntax(decision.content)) {
          // 2b) 模型直接给出答案 → 直接分块推送（省一次往返）
          const clean = stripToolSyntax(decision.content);
          for (const c of chunkText(clean)) {
            finalText += c;
            send('message.delta', { delta: c });
            await new Promise((r) => setTimeout(r, 8));
          }
        } else {
          // 2c) 决策为空 → 直接流式补一次
          for await (const delta of streamText({ messages })) {
            const clean = stripToolSyntax(delta);
            if (!clean) continue;
            finalText += clean;
            send('message.delta', { delta: clean });
          }
        }

        const assistantMsg = { id: uid('msg'), role: 'assistant', parts: [{ type: 'text', text: finalText }], createdAt: now(), isFinal: true };
        store.messages.push(assistantMsg);
        store.usage.turns += 1;
        save(store);
        send('turn.completed', { messageId: assistantMsg.id, mocked: !hasKey(), chars: finalText.length, tools: toolNotes.map((t) => t.name) });
      } catch (e) {
        send('turn.failed', { code: 'upstream_error', message: e.message, retryable: true });
      } finally {
        controller.close();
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
