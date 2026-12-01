// LEGACY-PROTOTYPE: 原型自有聊天/状态通道（非逆向产物、非云端契约）
// 依赖：components/ChatPanel.jsx；后续接入 /v1/conversations 时替换
import { load, save, uid, now } from '@/lib/store';
import { complete, streamText, hasKey } from '@/lib/llm';
import { systemPrompt } from '@/lib/prompts';
import { TOOLS, executeTool, isSideEffectTool } from '@/lib/tools';
import { modelStatus } from '@/server/ports/model.js';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { store as appStore } from '@/server/store';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { extractFacts } from '@/server/tomorrow/memoryExtract';
import { addPending } from '@/server/tomorrow/extractStore';
import { residentOf } from '@/server/tomorrow/memory/tier.js';
import { assembleSystemDynamic, parseRetrievalFactIds } from '@/server/tomorrow/memory/inject.js';
import { retrieveMemory } from '@/server/tomorrow/memory/retrieve.js';
import { listEventsFor } from '@/server/tomorrow/discovery/eventReader.js';
import { createRelationStore } from '@/server/tomorrow/relationGraph.js';
import { recordRetrievalEvents } from '@/server/tomorrow/events/ingest.js';
import { getPersona } from '@/server/tomorrow/persona';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// 2026-11-30 修复「记忆断裂」：新 UI 记忆页写的是 memory 域（memory.json），
// 记忆三档注入（2026-11-30，Claude 设计）：从 memory 域读 global 的有效事实，
// 经 tier（常驻/索引/按需）分档 + R1-R5 规则检索 + 预算裁剪，拼进单条 system 动态段。
// 禁忌 fact 不进 persona（禁忌走屏蔽链）；taboo 只取主题名常驻（见 inject）。
// G1 个人档案：称呼从偏好读（「称呼：X」→ X），读不到保持 '你'。
// 与 /api/tomorrow/profile 同口径：userName 存为 explicitPrefs 偏好文本「称呼：X」。
function readOwnerUserName(actor) {
  try {
    const prefs = appStore.explicitPrefs.listByOwner(actor) || [];
    for (const p of prefs) {
      const m = /^称呼：(.+)$/.exec(String(p.text || '').trim());
      if (m && m[1].trim()) return m[1].trim();
    }
  } catch (_) { /* 偏好读失败只影响称呼，退回 '你' */ }
  return '你';
}

// O17 助手人格：助手自称名从 persona 域读（仅用户确认起名后落库）；未起名/读失败退回 'Tomorrow'。
function readAgentPersonaName(actor) {
  try {
    const p = getPersona(appStore, actor);
    if (p && p.ok && p.persona && p.persona.name) return p.persona.name;
  } catch (_) { /* 人格读取失败只影响助手自称名，退回默认 */ }
  return 'Tomorrow';
}

function loadOwnerMemories(actor, userText, indexOmitted) {
  try {
    const mem = createMemoryStore();
    const out = [];
    const g = mem.list({ actor, scope: 'global' });
    if (g && g.ok && Array.isArray(g.items)) out.push(...g.items);
    // 完整 fact（含 subject/certainty 新坐标，旧数据缺省 self/stated）
    const facts = out.filter((f) => (f.type || 'fact') === 'fact');
    // 按需检索（R1-R5）：主题键 + 关系人名
    let personNames = [];
    try {
      const rs = createRelationStore();
      const g = rs.grouped(actor);
      for (const depth of Object.keys(g.groups || {})) {
        for (const e of (g.groups[depth] || [])) {
          [e.from, e.to].forEach((n) => { if (n && n !== '我' && n !== actor) personNames.push(n); });
        }
      }
    } catch (_) {}
    const ret = retrieveMemory({ facts, versions: [], userText, personNames, indexOmitted });
    // G4 被检索回写（期二）：命中写 system/shallow 事件（不回写 memory.json——GET 零写入）
    if (ret && ret.items && ret.items.length) {
      try { recordRetrievalEvents({ actor, items: ret.items }); } catch(_) { /* 事件丢失只丢溯源 */ }
    }
    // G4 消费侧（多 agent C 接力）：读历史「检索命中」事件 → 被检索的 fact 排到其主题组最前（「最近被用到」）
    let retrievalTexts = [];
    try {
      const evs = listEventsFor(actor, { limit: 60 });
      for (const e of evs) {
        if (e && e.channel === 'system' && e.text && e.text.indexOf('检索命中：') === 0) {
          retrievalTexts.push(...parseRetrievalFactIds(e.text));
        }
      }
    } catch(_) {}
    const assembled = assembleSystemDynamic({
      residents: residentOf(facts),
      allFacts: facts,
      retrieved: ret.items,
      reasonText: (ret.reasons[0] || '').replace(/^R\d+-/, ''),
      nowText: now(),
      userName: readOwnerUserName(actor),
      agentName: readAgentPersonaName(actor),
      retrievalTexts,
    });
    return { text: assembled.text, stats: assembled.stats };
  } catch (_) {
    return { text: '', stats: { residentCount: 0, indexCount: 0, indexOmitted: 0, bytes: 0, truncated: false } };
  }
}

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
  const session=ownerSession(req);
  if(!session.ok)return session.response;
  let body;
  try {body=await req.json();} catch {return Response.json({object:'error',message:'无效 JSON'},{status:400,headers:session.headers});}
  if(!body || typeof body.text !== 'string' || !body.text.trim() || body.text.length>2000) return Response.json({object:'error',message:'text 需为1–2000字的非空文本'},{status:400,headers:session.headers});
  const text=body.text.trim();
  // 新 UI（muse）对话：不传 tools——weather_get/news_search 依赖未接通的外部源、task_create 属被封闭的
  // legacy 旁路；把这三件给模型会让它自称"能查天气/搜资讯"（实际办不到），违反诚实能力边界。
  const noTools = body.noTools === true;
  // ⑤ 同 turn ID 串联：语音轮次透传 turnId（音频帧/ASR/LLM/TTS 同一轮次可对齐）；缺省生成（旧客户端兼容）
  const turnId=(typeof body.turnId==='string' && /^[A-Za-z0-9._-]{1,64}$/.test(body.turnId))?body.turnId:uid('turn');

  const store = load();
  const userMsg = { id: uid('msg'), role: 'user', parts: [{ type: 'text', text }], createdAt: now() };
  store.messages.push(userMsg);
  store.messages = store.messages.slice(-80);

  // Legacy fallback only records this conversation. Memory must use explicit user-controlled endpoints.

  const history = store.messages
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n') }));
  // 记忆三档注入（2026-11-30，Claude 设计）：常驻三份 + 索引目录 + R1-R5 按需检索，拼进单条 system
  const inj = loadOwnerMemories(session.actor, text, 0);
  const systemContent = systemPrompt() + '\n\n' + inj.text;
  const messages = [
    { role: 'system', content: systemContent },
    ...history,
  ];

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (ev, data) => controller.enqueue(encoder.encode(sse(ev, data)));
      const cancelled = () => { try { send('turn.cancelled', { turnId, reason: 'client_aborted' }); } catch (_) { /* 客户端已断开 */ } };
      let finalText = '';
      const toolNotes = [];
      try {
        const ms = modelStatus();
        send('turn.started', { turnId, model: ms, memories: inj.stats }); // 三档统计：residentCount/indexCount/indexOmitted/bytes/truncated（不静默省略）


        // 1) 工具决策（非流式 + tools）
        let decision = { content: '', toolCalls: [] };
        let providerFailed = null;
        try {
          decision = await complete(noTools
            ? { messages, temperature: 0.2, signal: req.signal }
            : { messages, tools: TOOLS, toolChoice: 'auto', temperature: 0.2, signal: req.signal });
          if (decision.ok === false) providerFailed = String(decision.message || 'provider_error');
        } catch (e) {
          console.error('[chat] decision failed:', e.message);
          providerFailed = String(e.message || e);
        }
        // ④ 取消不落成功：客户端取消（或底层返回 cancelled）→ 显式取消，不保存消息、不计数
        if (req.signal.aborted || (decision && decision.ok === false && decision.code === 'cancelled')) {
          cancelled();
          return;
        }
        if (providerFailed) {
          // 真实模型失败：显式 turn.failed，不把失败文案记为成功回复、不计入轮次
          try { send('turn.failed', { turnId, code: 'provider_error', message: providerFailed, retryable: true }); } catch (_) {}
          return;
        }
        {
        for (const call of decision.toolCalls || []) {
          const name = call.function?.name;
          let args = {};
          try {
            args = JSON.parse(call.function?.arguments || '{}');
          } catch {}
          if (isSideEffectTool(name)) {
            // TM0-03：封闭 legacy 旁路——有副作用动作必须走统一审批/执行（TM3），此处显式拒绝且不产生副作用
            send('tool.refused', { tool: name, args, reason: 'legacy path disabled: 需经统一 Proposal/Approval/Executor（TM3）', demo: true });
            toolNotes.push({ name, text: '（该动作未执行：legacy 路径已封闭，等待统一审批接入）' });
            continue;
          }
          send('tool.started', { tool: name, args, risk: 'low', approval: 'read-only', demo: true });
          const result = await executeTool(name, args, { store });
          send('tool.result', { tool: name, ok: result.ok, preview: String(result.text || '').slice(0, 200), demo: true });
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
          for await (const delta of streamText({ messages: followUp, signal:req.signal })) {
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
          for await (const delta of streamText({ messages, signal:req.signal })) {
            const clean = stripToolSyntax(delta);
            if (!clean) continue;
            finalText += clean;
            send('message.delta', { delta: clean });
          }
        }

        }

        // ④ 取消不落成功：流式结束后再次确认，取消则不保存、不计数、不发 completed
        if (req.signal.aborted) { cancelled(); return; }
        const assistantMsg = { id: uid('msg'), role: 'assistant', parts: [{ type: 'text', text: finalText }], createdAt: now(), isFinal: true };
        store.messages.push(assistantMsg);
        store.usage.turns += 1;
        save(store);
        send('turn.completed', { turnId, messageId: assistantMsg.id, model: modelStatus(), chars: finalText.length, tools: toolNotes.map((t) => t.name) });
        // 记忆抽取（fire-and-forget，不阻塞回复）：用户消息 → 候选入「待确认队列」，
        // 用户在记忆页点确认才落库（红线：不自动写入）。失败静默只记日志，不影响对话。
        try {
          extractFacts({ text }).then((ex) => {
            if (ex && ex.ok && Array.isArray(ex.facts) && ex.facts.length) {
              addPending(session.actor, ex.facts, { originText: text });
            }
          }).catch(() => {});
        } catch (_) {}
      } catch (e) {
        // ④ 取消 vs 失败分离：取消 → turn.cancelled；真实错误 → turn.failed（均不落成功）
        if (req.signal.aborted) {
          try { send('turn.cancelled', { turnId, reason: 'client_aborted' }); } catch (_) {}
        } else {
          try { send('turn.failed', { turnId, code: 'upstream_error', message: String((e && e.message) || e).slice(0, 300), retryable: true }); } catch (_) {}
        }
      } finally {
        try { controller.close(); } catch (_) {}
      }
    },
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
