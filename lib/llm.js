// DeepSeek OpenAI-compatible client + deterministic mock fallback.
// 能力门禁在底层：REAL_MODEL 未启用或未配置 → 一律 mock，绝不外呼（旧聊天/记忆/卡片/流式同受控）
import { gate, CAP } from '../server/ports/capability.js';
const BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const KEY = process.env.DEEPSEEK_API_KEY || '';
export const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';

export function hasKey() {
  return KEY.startsWith('sk-');
}

async function callDeepSeek(body, signal) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(90000), ...(signal ? [signal] : [])]),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`DeepSeek ${res.status}: ${t.slice(0, 300)}`);
  }
  return res.json();
}

/** Non-streaming completion. tools: OpenAI-style tool definitions. */
export async function complete({ messages, tools, toolChoice, json = false, model = MODEL, temperature = 0.6, signal, maxTokens }) {
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) return mockComplete({ messages, json });
  const body = { model, messages, temperature, stream: false };
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (tools && tools.length) { body.tools = tools; body.tool_choice = toolChoice || 'auto'; }
  if (json) body.response_format = { type: 'json_object' };
  try {
    const data = await callDeepSeek(body, signal);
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
    // 真实调用失败：显式失败，绝不静默回退 mock（失败不能被伪装成成功；调用方决定是否回退规则）
    console.error('[llm] provider error:', e.message);
    return { ok: false, code: 'provider_error', message: String((e && e.message) || e), mocked: false, content: '', toolCalls: [], usage: {} };
  }
}

/** Streaming text completion; yields deltas. */
export async function* streamText({ messages, model = MODEL, temperature = 0.6, signal, maxTokens }) {
  if (signal && signal.aborted) return; // ④ 已取消：0 增量（真实/mock 路径一致）
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) {
    yield* mockStream(messages, signal);
    return;
  }
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model, messages, temperature, stream: true, ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }) }),
    signal: AbortSignal.any([AbortSignal.timeout(120000), ...(signal ? [signal] : [])]),
  });
  if (!res.ok || !res.body) {
    // 真实调用失败：抛错，不回退 mock（失败不能被伪装成成功）
    const t = await res.text().catch(() => '');
    throw new Error(`DeepSeek stream failed: HTTP ${res.status} ${String(t).slice(0, 200)}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
  while (true) {
    if (signal && signal.aborted) return; // ④ 取消：停止产出，不把半截回复记为成功
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith('data:')) continue;
      const payload = s.slice(5).trim();
      if (payload === '[DONE]') return;
      try {
        const j = JSON.parse(payload);
        const delta = j.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch {
        /* ignore */
      }
    }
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
