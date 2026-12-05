// DeepSeek OpenAI-compatible client + deterministic mock fallback.
// 能力门禁在底层：REAL_MODEL 未启用或未配置 → 一律 mock，绝不外呼（旧聊天/记忆/卡片/流式同受控）
import { gate, CAP } from '../server/ports/capability.js';
import { BillingDispatchError } from '../server/tomorrow/billing/providerDispatch.js';
const BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const KEY = process.env.DEEPSEEK_API_KEY || '';

// ---- 模型矩阵（2026-12-05 全家桶接入 · 第一批）----
// 分功能模型，env 可配；旧 DEEPSEEK_MODEL 语义保留（MODEL 兼容导出与既有引用不变）。
//   chat：主对话/记忆抽取/分类标签生产者 → DEEPSEEK_CHAT_MODEL（缺省回落 DEEPSEEK_MODEL，再回落 deepseek-chat）
//   reasoner：判断旁路评估 → DEEPSEEK_REASONER_MODEL（默认 deepseek-reasoner；只用于旁路对照，不接主裁决）
export const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
export const CHAT_MODEL = process.env.DEEPSEEK_CHAT_MODEL || MODEL;
export const REASONER_MODEL = process.env.DEEPSEEK_REASONER_MODEL || 'deepseek-reasoner';
export const MODEL_MATRIX = Object.freeze({ chat: CHAT_MODEL, reasoner: REASONER_MODEL });
const FINISH_REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'insufficient_system_resource']);

// ---- 思考模式（移植自 xagent adapters/llm/deepseek：thinking + reasoning_effort）----
// 请求体契约：thinking:{type:'enabled'|'disabled'}；开启时再带 reasoning_effort（low|high|max）。
// 三档归一：只认 low/max，其余（含空/非法）按 high——与 xagent NormalizeThinkingEffort 一致。
export const THINKING_EFFORTS = Object.freeze(['low', 'high', 'max']);
export function normalizeThinkingEffort(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'low') return 'low';
  if (v === 'max') return 'max';
  return 'high';
}
// 进程级默认：DEEPSEEK_THINKING=1 开启；DEEPSEEK_REASONING_EFFORT 选档（默认 high）。
export const THINKING_ENABLED = process.env.DEEPSEEK_THINKING === '1';
export const THINKING_EFFORT_DEFAULT = normalizeThinkingEffort(process.env.DEEPSEEK_REASONING_EFFORT || 'high');

// 思考模式下 assistant 历史消息必须显式带 reasoning_content（空串也要传，省略会被供应商 400 拒绝）。
function applyThinking(body, { messages, thinking, thinkingEffort }) {
  const enabled = !!thinking;
  body.thinking = { type: enabled ? 'enabled' : 'disabled' };
  if (!enabled) return body;
  body.reasoning_effort = normalizeThinkingEffort(thinkingEffort);
  body.messages = (Array.isArray(messages) ? messages : []).map((m) => (
    m && m.role === 'assistant'
      ? { ...m, reasoning_content: typeof m.reasoning_content === 'string' ? m.reasoning_content : (typeof m.reasoning === 'string' ? m.reasoning : '') }
      : m
  ));
  return body;
}

export function hasKey() {
  return KEY.startsWith('sk-');
}

async function callDeepSeek(body, signal, dispatch) {
  const url = `${BASE}/chat/completions`;
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(90000), ...(signal ? [signal] : [])]),
    ...(dispatch ? { redirect: 'error' } : {}),
  };
  if (dispatch) {
    new Request(url, options); // Validate configuration before reserving.
    dispatch.beforeFetch('decision', options.signal);
  }
  const res = await fetch(url, options);
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`DeepSeek ${res.status}: ${t.slice(0, 300)}`);
  }
  if (!dispatch) return res.json();
  const data = await res.json();
  const message = data?.choices?.[0]?.message;
  if (data?.error || !Array.isArray(data?.choices) || !message || Array.isArray(message) ||
      (typeof message.content !== 'string' && message.content !== null && !Array.isArray(message.tool_calls))) {
    throw new BillingDispatchError('billing.reconciliation_required', '模型回执无法核对，已保留该轮预占');
  }
  dispatch.confirmFetch('decision');
  return data;
}

// ---- 结构化输出契约（2026-12-05 全家桶接入）----
// DeepSeek chat/completions 官方只文档化 response_format={type:'json_object'}（保证合法 JSON，不保证形状；
// 官方 Responses API 的 json_schema 属另一端点）。本客户端不发未文档化的顶层 output_schema 字段，
// 而是「客户端结构化契约」：① 真路径发 json_object；② schema 以指令拼进首条 system；③ 形状由调用方本地校验兜底。
function validateOutputSchema(outputSchema) {
  if (outputSchema === null || outputSchema === undefined) return { ok: true };
  const name = outputSchema?.name;
  const schema = outputSchema?.schema;
  if (typeof name !== 'string' || !/^[0-9A-Za-z_-]{1,64}$/.test(name) || !schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { ok: false, code: 'invalid_output_schema', message: 'outputSchema 需要 { name: string(≤64), schema: object }' };
  }
  return { ok: true, schema };
}
function applyOutputSchema(body, messages, schema) {
  body.response_format = { type: 'json_object' };
  const block = '只输出符合以下 JSON Schema 的 JSON，不要输出任何其他文字：\n' + JSON.stringify(schema);
  const msgs = (Array.isArray(messages) ? messages : []).map((m) => (m && typeof m === 'object' ? m : { role: 'user', content: '' }));
  if (msgs.length && msgs[0] && msgs[0].role === 'system') {
    body.messages = [{ ...msgs[0], content: String(msgs[0].content ?? '') + '\n\n' + block }, ...msgs.slice(1)];
  } else {
    body.messages = [{ role: 'system', content: block }, ...msgs];
  }
  return body;
}

/** Non-streaming completion. tools: OpenAI-style tool definitions. outputSchema: 客户端结构化契约（见上）。 */
export async function complete({ messages, tools, toolChoice, json = false, model = CHAT_MODEL, temperature = 0.6, signal, maxTokens, dispatch = null, thinking = THINKING_ENABLED, thinkingEffort = THINKING_EFFORT_DEFAULT, outputSchema = null }) {
  const schemaContract = validateOutputSchema(outputSchema);
  if (!schemaContract.ok) {
    // 非法结构化契约：显式失败，先于门禁、绝不静默 mock（失败不能被伪装成成功）。
    return { ok: false, code: schemaContract.code, message: schemaContract.message, mocked: false, content: '', toolCalls: [], usage: {} };
  }
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) return mockComplete({ messages, json: json || !!outputSchema });
  let body = { model, messages, temperature, stream: false };
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (tools && tools.length) { body.tools = tools; body.tool_choice = toolChoice || 'auto'; }
  if (json) body.response_format = { type: 'json_object' };
  body = applyThinking(body, { messages, thinking, thinkingEffort });
  if (outputSchema) body = applyOutputSchema(body, body.messages, outputSchema.schema);
  try {
    const data = await callDeepSeek(body, signal, dispatch);
    const msg = data.choices?.[0]?.message || {};
    return {
      content: msg.content || '',
      reasoning: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
      toolCalls: msg.tool_calls || [],
      usage: data.usage || {},
      mocked: false,
    };
  } catch (e) {
    // ④ 取消语义独立于失败：abort 不是 provider_error，调用方不得把取消记为成功回复
    if (signal && signal.aborted) {
      return { ok: false, code: 'cancelled', message: 'request cancelled', mocked: false, content: '', toolCalls: [], usage: {} };
    }
    if (e instanceof BillingDispatchError) {
      return { ok: false, code: e.code, message: e.message, mocked: false, content: '', toolCalls: [], usage: {} };
    }
    // 真实调用失败：显式失败，绝不静默回退 mock（失败不能被伪装成成功；调用方决定是否回退规则）
    console.error('[llm] provider error:', e.message);
    return { ok: false, code: 'provider_error', message: String((e && e.message) || e), mocked: false, content: '', toolCalls: [], usage: {} };
  }
}

/** Streaming text completion; yields deltas. 思考增量走 onReasoning 回调，不进正文。 */
export async function* streamText({ messages, model = CHAT_MODEL, temperature = 0.6, signal, maxTokens, dispatch = null, onUsage, requireReceipt = false, thinking = THINKING_ENABLED, thinkingEffort = THINKING_EFFORT_DEFAULT, onReasoning = null }) {
  if (signal && signal.aborted) return; // ④ 已取消：0 增量（真实/mock 路径一致）
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) {
    yield* mockStream(messages, signal);
    return;
  }
  const url = `${BASE}/chat/completions`;
  const body = applyThinking(
    { model, messages, temperature, stream: true, ...(onUsage ? { stream_options: { include_usage: true } } : {}), ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }) },
    { messages, thinking, thinkingEffort },
  );
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(120000), ...(signal ? [signal] : [])]),
    ...(dispatch ? { redirect: 'error' } : {}),
  };
  if (dispatch) {
    new Request(url, options);
    dispatch.beforeFetch('answer', options.signal);
  }
  const res = await fetch(url, options);
  if (!res.ok || !res.body) {
    // 真实调用失败：抛错，不回退 mock（失败不能被伪装成成功）
    const t = await res.text().catch(() => '');
    throw new Error(`DeepSeek stream failed: HTTP ${res.status} ${String(t).slice(0, 200)}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let finishReason;
  let hasText = false;
  let usage;
  let reasoning = '';
  const unverified = () => new BillingDispatchError('billing.reconciliation_required', '模型流回执不完整，已保留该轮预占');
  const readLine = (line) => {
    const s = line.trim();
    if (!s.startsWith('data:')) {
      if ((dispatch || requireReceipt) && /^event:\s*error$/.test(s)) throw unverified();
      return {};
    }
    const payload = s.slice(5).trim();
    if (payload === '[DONE]') {
      if (dispatch || requireReceipt) {
        if (!hasText) throw unverified(); /* 一个字都没出：确实失败，如实抛 */
        if (!FINISH_REASONS.has(finishReason)) throw unverified();
        dispatch?.confirmFetch('answer');
      }
      if (usage) onUsage?.(usage);
      return { done: true };
    }
    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      if (dispatch || requireReceipt) throw unverified();
      if (hasText) console.warn('[llm] malformed chunk after text; ignored');
      return {};
    }
    if (json?.usage && typeof json.usage === 'object') usage = json.usage;
    const choice = json?.choices?.[0];
    const delta = choice?.delta?.content;
    // 思考增量：累积 + 回调，绝不混入正文（移植 xagent sink.OnReasoning 语义）。
    const reasoningDelta = choice?.delta?.reasoning_content;
    if (typeof reasoningDelta === 'string' && reasoningDelta) {
      reasoning += reasoningDelta;
      if (onReasoning) onReasoning(reasoningDelta);
    }
    if (dispatch || requireReceipt) {
      if (json?.error || !Array.isArray(json?.choices) ||
          (!choice && (!json.usage || typeof json.usage !== 'object'))) {
        throw unverified();
      }
      if (choice?.finish_reason != null) {
        if (!FINISH_REASONS.has(choice.finish_reason)) throw unverified();
        finishReason = choice.finish_reason;
      }
      if (delta != null && typeof delta !== 'string') throw unverified();
      if (delta?.trim()) hasText = true;
    }
    return { delta };
  };
  try {
    while (true) {
      if (signal && signal.aborted) return; // ④ 取消：停止产出，不把半截回复记为成功
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const { done, delta } = readLine(line);
        if (done) return;
        if (delta) yield delta;
      }
    }
    if ((dispatch || requireReceipt) && !readLine(buf + decoder.decode()).done) {
      throw unverified();
    }
  } finally {
    try { reader.releaseLock(); } catch (_) { /* 已关闭 */ }
  }
}

function lastUser(messages) {
  const m = [...messages].reverse().find((x) => x.role === 'user');
  return m ? m.content : '';
}

function mockComplete({ messages, json }) {
  const q = lastUser(messages);
  if (json) {
    return { content: JSON.stringify({ memories: [], reply: '（mock）收到：' + q.slice(0, 40) }), toolCalls: [], usage: {}, mocked: true };
  }
  return { content: mockReply(q), toolCalls: [], usage: {}, mocked: true };
}

async function* mockStream(messages, signal) {
  const text = mockReply(lastUser(messages));
  for (const ch of text.match(/[\s\S]{1,6}/g) || []) {
    if (signal && signal.aborted) return; // ④ 取消：停止产出
    await new Promise((r) => setTimeout(r, 18));
    yield ch;
  }
}

function mockReply(q) {
  if (!q) return '你好，我是 Tomorrow（当前为离线 mock 模式）。真实模型尚未启用，配置密钥不会自动授权调用。';
  if (/天气/.test(q)) return '（mock）今天上海多云转晴，13–21°C，东南风 2 级，适合出门。需要我把明天的天气也放进早报吗？';
  if (/推荐|新闻|资讯/.test(q)) return '（mock）今天值得关注的 3 条：① AI 芯片供应链新变化 ② 本地生活补贴新规 ③ 你的项目周报已生成。想展开哪条？';
  if (/记住/.test(q)) return '（mock）这条内容尚未保存为记忆。请到记忆页显式记录，本聊天不会自动提取记忆。';
  return `（mock 模式）你说的是「${q.slice(0, 60)}」。当前只作演示回复，真实模型仍未启用。`;
}
