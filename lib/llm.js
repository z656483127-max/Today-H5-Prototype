// DeepSeek OpenAI-compatible client + deterministic mock fallback.
// 能力门禁在底层：REAL_MODEL 未启用或未配置 → 一律 mock，绝不外呼（旧聊天/记忆/卡片/流式同受控）
//
// 第二批（filter-1to7 ②+③ 合并）：熔断器 + retryPolicy 接线。
//   ② 熔断器：连续 provider 失败 ≥ LLM_CIRCUIT_FAILURE_THRESHOLD（默认 3）→ OPEN；
//     冷却 LLM_CIRCUIT_COOLDOWN_MS（默认 30000ms）后下一次请求为半开探针：成功恢复 CLOSED、失败再断。
//     落在 complete/streamText 真实路径入口——熔断是「停止外呼」，不碰 billing 预占（不计数、不派发、不结算）。
//   ③ retryPolicy：429/502/503/504 与 request_not_sent（传输未发出）自动重试，最多 3 次，
//     退避 0.5/1.5/3s（LLM_RETRY_DELAYS_MS 逗号分隔可覆盖，测试用）。流已建立（streamEstablished）绝不重放；
//     带 billing dispatch（预占台账）的请求不自动重放——一次预占一次派发，重试属新 run 的新派发。
//   诚实失败：熔断/重试耗尽一律显式 provider_error（complete 返回 ok:false / 流式抛错），绝不回退 mock。
import { createHash } from 'node:crypto';
import { gate, CAP } from '../server/ports/capability.js';
import { classifyRetry, RETRY_DELAYS_MS, MAX_ATTEMPTS } from '../server/ports/retryPolicy.js';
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

// ---- 熔断器（filter-1to7 ②）----------------------------------------------
function readIntEnv(name, fallback, min) {
  const raw = String(process.env[name] ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}
export const CIRCUIT_FAILURE_THRESHOLD = readIntEnv('LLM_CIRCUIT_FAILURE_THRESHOLD', 3, 1);
export const CIRCUIT_COOLDOWN_MS = readIntEnv('LLM_CIRCUIT_COOLDOWN_MS', 30000, 0);

const breaker = { state: 'closed', failures: 0, openedAt: 0 };

/** 观测出口（运维/测试）：{state: closed|open|half_open, failures, openedAt, threshold, cooldownMs} */
export function circuitStatus() {
  return { state: breaker.state, failures: breaker.failures, openedAt: breaker.openedAt, threshold: CIRCUIT_FAILURE_THRESHOLD, cooldownMs: CIRCUIT_COOLDOWN_MS };
}
/** 测试复位（生产无调用点）：回到 closed 且计数清零。 */
export function resetCircuitBreaker() {
  breaker.state = 'closed';
  breaker.failures = 0;
  breaker.openedAt = 0;
}
// 入口检查：closed 放行；open 未过冷却 → 快速失败（显式 provider_error，不碰 billing）；
// open 已过冷却 → 转 half_open 放行一个探针；half_open → 快速失败（同一时刻只有一个探针在途）。
function circuitCheck() {
  if (breaker.state === 'closed') return null;
  if (breaker.state === 'half_open') {
    return { code: 'provider_error', circuit: 'half_open', message: '[circuit] 熔断半开探针进行中，本次跳过外呼（显式 provider_error，不回退 mock）' };
  }
  if (Date.now() - breaker.openedAt >= CIRCUIT_COOLDOWN_MS) {
    breaker.state = 'half_open';
    return null;
  }
  return { code: 'provider_error', circuit: 'open', message: `[circuit] 熔断开启：连续失败 ≥ ${CIRCUIT_FAILURE_THRESHOLD} 次，冷却 ${CIRCUIT_COOLDOWN_MS}ms 内停止外呼（显式 provider_error，不回退 mock）` };
}
// 计作 provider 不可用：429（限流）与 5xx（服务端故障）与 request_not_sent（网络未发出）。
// 4xx 客户端错误、取消、billing 错误不计——那些不是 provider 健康信号。
function circuitCountsAsFailure(code) {
  if (code === 'request_not_sent') return true;
  const match = typeof code === 'string' && /^upstream_http_(\d{3})$/.exec(code);
  if (!match) return false;
  const status = Number(match[1]);
  return status === 429 || status >= 500;
}
function circuitRecordFailure() {
  breaker.failures += 1;
  if (breaker.failures >= CIRCUIT_FAILURE_THRESHOLD && breaker.state !== 'open') {
    breaker.state = 'open';
    breaker.openedAt = Date.now();
    console.warn(`[llm] circuit breaker OPEN（连续失败 ${breaker.failures}/${CIRCUIT_FAILURE_THRESHOLD}，冷却 ${CIRCUIT_COOLDOWN_MS}ms）`);
  }
}
function circuitRecordSuccess() {
  breaker.failures = 0;
  breaker.state = 'closed';
}

// ---- retryPolicy 接线（filter-1to7 ③）-------------------------------------
// 退避序列默认沿用 H7 口径 RETRY_DELAYS_MS（500/1500/3000）；LLM_RETRY_DELAYS_MS 逗号分隔覆盖（测试用）。
function parseRetryDelays() {
  const raw = String(process.env.LLM_RETRY_DELAYS_MS ?? '').trim();
  if (!raw) return RETRY_DELAYS_MS;
  const parts = raw.split(',').map((part) => Number.parseInt(part.trim(), 10));
  if (!parts.length || parts.some((n) => !Number.isInteger(n) || n < 0)) return RETRY_DELAYS_MS;
  return parts;
}
const EFFECTIVE_RETRY_DELAYS_MS = parseRetryDelays();
function retryDelayForAttempt(attempt) {
  return EFFECTIVE_RETRY_DELAYS_MS[Math.min(attempt - 1, 2)] ?? 0;
}

// 结构化错误：H2 口径 code（upstream_http_<status> / request_not_sent / cancelled / provider_error），
// 保留可读 message（原样透传 provider 回执片段）；retryPolicy 只消费 code。
function providerFault(code, message, extra = {}) {
  const fault = new Error(message);
  fault.code = code;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) fault[key] = value;
  }
  return fault;
}
// 无 code 的原始异常分类，与 ports/plannerGateway.js classifyProviderError 口径一致：
// 网络类 → request_not_sent（可重发）；取消类 → cancelled；其余 → provider_error。
function classifyTransportError(error) {
  const message = String((error && error.message) || error || '');
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|socket|network/i.test(message)) return 'request_not_sent';
  if (/cancelled|aborted/i.test(message)) return 'cancelled';
  return 'provider_error';
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cancel = providerFault('cancelled', 'request cancelled');
    if (signal && signal.aborted) { reject(cancel); return; }
    let timer;
    const finish = (done) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      done();
    };
    const onAbort = () => finish(() => reject(cancel));
    timer = setTimeout(() => finish(resolve), ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

// 单次 provider 调用 + 重试环：成功清熔断计数；失败按 retryPolicy 判定。
// billing 预占互操作：dispatch 存在时绝不自动重放——一次预占一次派发
// （providerDispatch 会拒绝同 phase 二次 beforeFetch），重试属新 run 的新派发。
async function callWithRetry(run, { signal, dispatch }) {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      const result = await run();
      circuitRecordSuccess();
      return result;
    } catch (error) {
      if (error instanceof BillingDispatchError || (signal && signal.aborted)) throw error;
      const fault = (error && typeof error.code === 'string' && error.code !== '')
        ? error
        : providerFault(classifyTransportError(error), String((error && error.message) || error));
      if (circuitCountsAsFailure(fault.code)) circuitRecordFailure();
      const decision = classifyRetry({ error: fault, attempt });
      if (decision.retry && !dispatch) {
        const delay = retryDelayForAttempt(attempt);
        if (delay > 0) console.warn(`[llm] retry attempt ${attempt + 1}/${MAX_ATTEMPTS} after ${fault.code}（${delay}ms 退避）`);
        await sleep(delay, signal);
        continue;
      }
      if (attempt > 1) fault.attempts = attempt;
      throw fault;
    }
  }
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
    const status = res.status;
    // H2 口径结构化 code：upstream_http_<status>（retryPolicy 按码判重试）
    throw providerFault('upstream_http_' + status, `DeepSeek ${status}: ${t.slice(0, 300)}`, { status });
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
  // ② 熔断入口（真实路径）：open/半开未过 → 显式 provider_error；不计数、不碰 billing 预占。
  // 取消优先于熔断：aborted 信号照旧走 fetch 中止路径 → cancelled（契约 ④ 不变）。
  const trip = (signal && signal.aborted) ? null : circuitCheck();
  if (trip) {
    return { ok: false, code: trip.code, message: trip.message, mocked: false, content: '', toolCalls: [], usage: {}, circuit: trip.circuit };
  }
  let body = { model, messages, temperature, stream: false };
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (tools && tools.length) { body.tools = tools; body.tool_choice = toolChoice || 'auto'; }
  if (json) body.response_format = { type: 'json_object' };
  body = applyThinking(body, { messages, thinking, thinkingEffort });
  if (outputSchema) body = applyOutputSchema(body, body.messages, outputSchema.schema);
  try {
    // ③ retryPolicy 接线：429/502/503/504 + request_not_sent 自动重试（带 dispatch 不重放）
    const data = await callWithRetry(() => callDeepSeek(body, signal, dispatch), { signal, dispatch });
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
    // 真实调用失败（含熔断外呼失败/重试耗尽）：显式失败，绝不静默回退 mock（失败不能被伪装成成功）
    console.error('[llm] provider error:', e.message);
    const failure = { ok: false, code: 'provider_error', message: String((e && e.message) || e), mocked: false, content: '', toolCalls: [], usage: {} };
    if (e && Number.isInteger(e.status)) failure.status = e.status;
    if (e && Number.isInteger(e.attempts) && e.attempts > 1) failure.attempts = e.attempts;
    return failure;
  }
}

/** Streaming text completion; yields deltas. 思考增量走 onReasoning 回调，不进正文。 */
export async function* streamText({ messages, model = CHAT_MODEL, temperature = 0.6, signal, maxTokens, dispatch = null, onUsage, requireReceipt = false, thinking = THINKING_ENABLED, thinkingEffort = THINKING_EFFORT_DEFAULT, onReasoning = null }) {
  if (signal && signal.aborted) return; // ④ 已取消：0 增量（真实/mock 路径一致）
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) {
    yield* mockStream(messages, signal);
    return;
  }
  // ② 熔断入口（真实路径）：断开即抛 provider_error——零外呼、不碰 billing 预占。
  const trip = circuitCheck();
  if (trip) {
    throw Object.assign(new Error(trip.message), { code: trip.code, circuit: trip.circuit });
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
  // ③ 初始建连走重试环（流尚未建立，重放安全）；流一旦建立绝不重放（retryPolicy.streamEstablished）。
  let res;
  try {
    res = await callWithRetry(async () => {
      if (dispatch) {
        new Request(url, options);
        dispatch.beforeFetch('answer', options.signal);
      }
      const response = await fetch(url, options);
      if (!response.ok || !response.body) {
        const t = await response.text().catch(() => '');
        throw providerFault('upstream_http_' + response.status, `DeepSeek ${response.status}: ${String(t).slice(0, 200)}`, { status: response.status });
      }
      return response;
    }, { signal, dispatch });
  } catch (error) {
    if (error instanceof BillingDispatchError || (signal && signal.aborted)) throw error;
    // 真实流式失败：抛错，不回退 mock（失败不能被伪装成成功）
    throw providerFault(
      (error && typeof error.code === 'string' && error.code) || classifyTransportError(error),
      'DeepSeek stream failed: ' + String((error && error.message) || error),
      {
        ...((error && Number.isInteger(error.status)) ? { status: error.status } : {}),
        ...((error && Number.isInteger(error.attempts)) ? { attempts: error.attempts } : {}),
      },
    );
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
  } catch (error) {
    // 流已建立后的失败绝不重放（retryPolicy.streamEstablished）；
    // 网络级失败计熔断（provider 健康信号）；billing/取消不计。
    if (!(error instanceof BillingDispatchError) && !(signal && signal.aborted)) {
      const code = (error && typeof error.code === 'string' && error.code) || classifyTransportError(error);
      if (circuitCountsAsFailure(code)) circuitRecordFailure();
    }
    throw error;
  } finally {
    try { reader.releaseLock(); } catch (_) { /* 已关闭 */ }
  }
}

// ---- 动态前缀缓存（2026-12-05 拼接计划 · 第二项）----
// DeepSeek/OpenAI 兼容端点做的是「provider 侧自动前缀缓存」：请求开头逐 token 相同的部分命中缓存、只对变化尾巴计费。
// 本地能做且必须做对的是两件事：
//   ① 前缀稳定性可观测：逐轮对比消息窗，算出「与上一轮逐消息相同的最长前缀」（命中前缀）与「拼接的变化尾巴」——
//      工具回填轮 = 旧窗原样 + 追加 assistant/tool 消息 → 前缀 = 整个旧窗；system/历史任一消息变动 → 前缀在变动处截断。
//   ② 用量口径不动：readCacheUsage 只读取 provider 回报的 hit/miss，不改写、不累加、不替代 usage（计费/台账仍用原 usage 对象）。
// 纯函数/纯内存，不外呼、不碰 billing；调用方（reply.js）按每个回复建一个 tracker，轮与轮之间串联。
function messageDigest(message) {
  const m = message && typeof message === 'object' ? message : {};
  return createHash('sha1').update(JSON.stringify([m.role ?? null, m.content ?? null, m.tool_calls ?? null, m.tool_call_id ?? null, m.name ?? null])).digest('hex');
}

function messageChars(message) {
  const m = message && typeof message === 'object' ? message : {};
  const content = typeof m.content === 'string' ? m.content : m.content == null ? '' : JSON.stringify(m.content);
  return content.length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
}

export function createPromptPrefixTracker() {
  let prev = null;
  let round = 0;
  return {
    // 观察本轮即将发送的消息窗，返回与上一轮的前缀/尾巴划分，并把本轮记为下一轮的比较基线。
    observe(messages) {
      const list = Array.isArray(messages) ? messages : [];
      const digests = list.map(messageDigest);
      let shared = 0;
      if (prev) {
        const limit = Math.min(prev.length, digests.length);
        while (shared < limit && prev[shared] === digests[shared]) shared += 1;
      }
      let prefixChars = 0;
      let tailChars = 0;
      list.forEach((m, i) => { if (i < shared) prefixChars += messageChars(m); else tailChars += messageChars(m); });
      round += 1;
      prev = digests;
      return {
        round,
        messages: list.length,
        prefixMessages: shared,
        tailMessages: list.length - shared,
        prefixChars,
        tailChars,
        prefixKey: createHash('sha1').update(digests.slice(0, shared).join('|')).digest('hex').slice(0, 16),
        reused: shared > 0,
      };
    },
  };
}

// provider 回报的缓存用量（只读）：DeepSeek = prompt_cache_hit_tokens/prompt_cache_miss_tokens；
// OpenAI 兼容 = prompt_tokens_details.cached_tokens。未回报 → reported:false、hit=0（不臆造命中）。
export function readCacheUsage(usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const num = (v) => (Number.isFinite(v) && v >= 0 ? Math.trunc(v) : null);
  const promptTokens = num(u.prompt_tokens);
  const hit = num(u.prompt_cache_hit_tokens) ?? num(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens);
  const miss = num(u.prompt_cache_miss_tokens);
  if (hit === null && miss === null) return { reported: false, promptTokens, hitTokens: 0, missTokens: promptTokens };
  const hitTokens = promptTokens !== null && hit !== null ? Math.min(hit, promptTokens) : (hit ?? 0);
  const missTokens = miss !== null ? miss : (promptTokens !== null ? Math.max(0, promptTokens - hitTokens) : null);
  return { reported: true, promptTokens, hitTokens, missTokens };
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
