// DeepSeek OpenAI-compatible client + deterministic mock fallback.
// 能力门禁在底层：REAL_MODEL 未启用或未配置 → 一律 mock，绝不外呼（旧聊天/记忆/卡片/流式同受控）
import { gate, CAP } from '../server/ports/capability.js';
import { BillingDispatchError } from '../server/tomorrow/billing/providerDispatch.js';
const BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const KEY = process.env.DEEPSEEK_API_KEY || '';
export const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const FINISH_REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'insufficient_system_resource']);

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

/** Non-streaming completion. tools: OpenAI-style tool definitions. */
export async function complete({ messages, tools, toolChoice, json = false, model = MODEL, temperature = 0.6, signal, maxTokens, dispatch = null }) {
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) return mockComplete({ messages, json });
  const body = { model, messages, temperature, stream: false };
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (tools && tools.length) { body.tools = tools; body.tool_choice = toolChoice || 'auto'; }
  if (json) body.response_format = { type: 'json_object' };
  try {
    const data = await callDeepSeek(body, signal, dispatch);
    const msg = data.choices?.[0]?.message || {};
    return {
      content: msg.content || '',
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

/** Streaming text completion; yields deltas. */
export async function* streamText({ messages, model = MODEL, temperature = 0.6, signal, maxTokens, dispatch = null, onUsage, requireReceipt = false }) {
  if (signal && signal.aborted) return; // ④ 已取消：0 增量（真实/mock 路径一致）
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) {
    yield* mockStream(messages, signal);
    return;
  }
  const url = `${BASE}/chat/completions`;
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model, messages, temperature, stream: true, ...(onUsage ? { stream_options: { include_usage: true } } : {}), ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }) }),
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
        if (!hasText || !FINISH_REASONS.has(finishReason)) throw unverified();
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
      return {};
    }
    if (json?.usage && typeof json.usage === 'object') usage = json.usage;
    const choice = json?.choices?.[0];
    const delta = choice?.delta?.content;
    if (dispatch || requireReceipt) {
      if (json?.error || !Array.isArray(json?.choices) ||
          (!choice && (!json.usage || typeof json.usage !== 'object'))) throw unverified();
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
