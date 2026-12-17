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
import { channel } from 'node:diagnostics_channel';
const observations = channel('today.provider.result');
function observeFailure(error, guard) {
  observations.publish(guard.timedOut() ? 'timeout' :
    ({401:'auth',402:'balance',403:'forbidden',429:'rate'}[error?.status] || 'unavailable'));
}
import { createHash } from 'node:crypto';
import { gate, CAP } from '../server/ports/capability.js';
import { classifyRetry, RETRY_DELAYS_MS, MAX_ATTEMPTS } from '../server/ports/retryPolicy.js';
import { BillingDispatchError } from '../server/tomorrow/billing/providerDispatch.js';
import { reportModelFallback } from '../server/tomorrow/contracts/modelFallback.js';
const BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const KEY = process.env.DEEPSEEK_API_KEY || '';

// ---- 请求超时（2026-12-10 稳定性线）----
// 超时与「用户取消」必须是两种语义：AbortSignal.timeout() 触发的 abort 同样以 "aborted"
// 出现在 error.message 里，旧实现把它归成 cancelled → 前端显示「已停止生成」且不重试。
// 这里把两个 deadline 显式化（env 可覆盖，测试用小值），并用 guard 标志区分「超时」与「客户端取消」。
export const COMPLETE_TIMEOUT_MS = readIntEnv('LLM_COMPLETE_TIMEOUT_MS', 90000, 100);
export const STREAM_TIMEOUT_MS = readIntEnv('LLM_STREAM_TIMEOUT_MS', 120000, 100);
function timeoutText(ms) {
  return `模型响应超时（${Math.max(1, Math.round(ms / 1000))} 秒未完成），可以重试`;
}
function createRequestGuard(ms, outerSignal) {
  const deadline = AbortSignal.timeout(ms);
  const signal = AbortSignal.any([deadline, ...(outerSignal ? [outerSignal] : [])]);
  // 客户端真取消优先：外层 signal 已 abort 时不把这次失败归为超时。
  return { signal, ms, timedOut: () => deadline.aborted && !(outerSignal && outerSignal.aborted) };
}

// ---- 模型矩阵（2026-12-05 全家桶接入 · 第一批）----
// 分功能模型，env 可配；旧 DEEPSEEK_MODEL 语义保留（MODEL 兼容导出与既有引用不变）。
//   chat：主对话/记忆抽取/分类标签生产者 → DEEPSEEK_CHAT_MODEL（缺省回落 DEEPSEEK_MODEL，再回落 deepseek-chat）
//   reasoner：判断旁路评估 → DEEPSEEK_REASONER_MODEL（默认 deepseek-reasoner；只用于旁路对照，不接主裁决）
export const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
export const CHAT_MODEL = process.env.DEEPSEEK_CHAT_MODEL || MODEL;
export const REASONER_MODEL = process.env.DEEPSEEK_REASONER_MODEL || 'deepseek-reasoner';
export const MODEL_MATRIX = Object.freeze({ chat: CHAT_MODEL, reasoner: REASONER_MODEL });

// ---- 模型降级链（G2 · 能力层 · 2026-12-11）----
// 目标：主型号熔断打开 / 重试耗尽时，按角色再用「同供应商的次级型号」试一次；仍失败才如实报错。
// 开关 TOMORROW_MODEL_FALLBACK 默认关：关着时 complete/streamText 的请求序列、重试、熔断、错误码
// 与本次改动前逐字一致（由 lib/llm-circuit-retry.test.mjs 全量守着）。
// 角色口径与 MODEL_MATRIX 一致：chat（主对话/记忆抽取/后台执行）、reasoner（判断旁路）；
// 次级型号可配：
//   chat      → DEEPSEEK_CHAT_FALLBACK_MODEL（缺省 deepseek-flash，即同一家的轻量型号）
//   reasoner  → DEEPSEEK_REASONER_FALLBACK_MODEL（缺省 deepseek-chat）
// 不做跨供应商降级（角色表里 openai_compatible 仍是未接入的预留位）。
export function modelFallbackEnabled(env = process.env) {
  return env.TOMORROW_MODEL_FALLBACK === '1';
}
export const FALLBACK_MODEL_MATRIX = Object.freeze({
  chat: process.env.DEEPSEEK_CHAT_FALLBACK_MODEL || 'deepseek-flash',
  reasoner: process.env.DEEPSEEK_REASONER_FALLBACK_MODEL || 'deepseek-chat',
});
export function fallbackModelFor({ model, explicit = null } = {}) {
  const primary = model || CHAT_MODEL;
  const role = primary === REASONER_MODEL ? 'reasoner' : 'chat';
  const configured = typeof explicit === 'string' && explicit.trim() ? explicit.trim() : FALLBACK_MODEL_MATRIX[role];
  if (configured && configured !== primary) return { role, model: configured };
  // 配置值等于主型号（或配置缺失）：同供应商再挑一个确定不同的次级型号，绝不对同型号重放。
  const alt = primary === 'deepseek-chat' ? 'deepseek-flash' : (role === 'reasoner' ? 'deepseek-chat' : 'deepseek-flash');
  return alt !== primary ? { role, model: alt } : null;
}
const FALLBACK_STATUSES = new Set([429, 502, 503, 504]);
// 哪些失败算「主型号不可用」：熔断打开/半开、429/5xx、传输未发出、内部重试已耗尽。
// 400 这类客户端错误不降级（换型号也不会好，只会多花一次钱）；超时不算（换型号大概率同样超时，
// 而且调用方已经等满一个 deadline）；取消/计费错误不降级。
function fallbackWorthy({ code, circuit, status, attempts, mocked } = {}) {
  if (mocked) return false;
  if (circuit === 'open' || circuit === 'half_open') return true;
  if (code === 'request_not_sent') return true;
  if (code === 'provider_timeout') return false;
  if (Number.isInteger(status) && (FALLBACK_STATUSES.has(status) || status >= 500)) return true;
  return Number.isInteger(attempts) && attempts >= MAX_ATTEMPTS;
}
function fallbackEligible({ options, result, effectiveModel } = {}) {
  if (!modelFallbackEnabled()) return null;
  if (!options || options.__fallbackAttempt) return null;
  if (options.dispatch) return null; // 一次预占一次派发：带计费预占的失败不回退（记账口径不破）
  if (options.signal && options.signal.aborted) return null;
  if (options.suiteTools) return null; // 官方服务端工具只能走 deepseek-flash，换型号会被 400
  if (hasFileContentPart(options.messages)) return null; // 文件引用轮次同理只能走文件型号
  if (!fallbackWorthy(result)) return null;
  const plan = fallbackModelFor({ model: effectiveModel, explicit: options.fallbackModel });
  if (!plan || plan.model === effectiveModel) return null;
  return { ...plan, from: effectiveModel, reason: result.circuit ? 'circuit_' + result.circuit : (result.status ? 'upstream_http_' + result.status : (result.code || 'provider_error')) };
}
function fallbackTokens(usage) {
  const prompt = Number(usage && usage.prompt_tokens);
  const completion = Number(usage && usage.completion_tokens);
  return {
    inputTokens: Number.isFinite(prompt) && prompt > 0 ? prompt : 0,
    outputTokens: Number.isFinite(completion) && completion > 0 ? completion : 0,
  };
}
function reportFallback({ plan, ok, ms, usage = null, at = Date.now() }) {
  const tokens = fallbackTokens(usage);
  reportModelFallback({
    from: plan.from, to: plan.model, role: plan.role, reason: plan.reason,
    ok: ok !== false, ms: Number(ms) || 0, at, ...tokens,
  });
}
const FINISH_REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'insufficient_system_resource']);

// ---- 官方服务端工具（联网搜索 / 阅读链接）----
// Chat Completions 扩展字段（api-docs.deepseek.com/zh-cn/guides/web_tools）：
//   请求 tools:[{type:'deepseek_web_search'},{type:'deepseek_read_url'}]，模型自行决定是否联网，搜索/抓取在服务端完成；
//   与普通 function tools **不能混用**（混用 400），tool_choice 也不能指定这两个工具（400）。
//   关闭思考 = 联网搜索（搜索 + 引用）；开启思考 = 深度思考搜索（多步检索）。
// 本客户端把服务端工具走独立参数 suiteTools：声明了它就不再发普通 tools / tool_choice，
// 响应按 message.server_tool_calls + message.annotations 解析成可回传的调用块与引用。
export const SUITE_TOOL_NAMES = Object.freeze(['deepseek_web_search', 'deepseek_read_url']);
export const SUITE_TOOL_SET = new Set(SUITE_TOOL_NAMES);
export const SUITE_MODEL = process.env.DEEPSEEK_SUITE_MODEL || 'deepseek-flash';
const SUITE_CALLS_JSON_CAP = 262144; // 单条 assistant 消息里 server_tool_calls 的持久化上限（signature 必须保留）
const SUITE_CITATIONS_CAP = 131072;
const SUITE_MAX_CALLS = 64;
const SUITE_MAX_CITATIONS = 32;
// ---- 官方文件引用（Files API）----
// 官方文档：文件引用只在 deepseek-flash 的对话请求里可用；Chat Completions 的形状是扁平
// {"type":"file","file_id":"file-api-…"}（不是 Anthropic Messages 的 document/source）。
// 主对话默认 deepseek-chat 不支持文件块 → 请求里出现 file part 时自动换文件模型（可在 env 覆盖）。
export const FILES_MODEL = process.env.DEEPSEEK_FILES_MODEL || SUITE_MODEL;
export function hasFileContentPart(messages) {
  if (!Array.isArray(messages)) return false;
  for (const message of messages) {
    if (!message || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part && part.type === 'file' && (typeof part.file_id === 'string' || (part.file && typeof part.file.file_id === 'string'))) return true;
    }
  }
  return false;
}
// ---- 失效文件引用兜底（P0 2026-12-17）----
// 生产 400 原文：".messages: the following file_ids do not exist or are not created under your account: file-api-…"
// 文件在供应商侧过期/被删/换过 Key 后，整轮请求都会被拒。识别这一类 400，去掉 file part（保留文字）重试一次。
const MISSING_FILE_RE = /file_ids?\b[\s\S]{0,80}?(?:do(?:es)? not exist|not created under your account)/i;
export function isMissingFileError(message) {
  return MISSING_FILE_RE.test(String(message || ''));
}
export const MISSING_FILE_NOTE = '（系统说明：这条消息原本带的附件引用已失效，这一轮看不到文件本身。回答需要文件内容时，照实说看不到，请他重新发一次；不要编造文件内容。）';
function isFilePart(part) {
  return !!part && part.type === 'file';
}
/** 把消息里的 file part 去掉、保留文字：只剩文字时 content 退回字符串（旧请求形状）。
 *  note/fallbackText 只追加在原本带 file part 的消息后面；其余消息原样返回（同一引用）。 */
export function stripFileParts(messages, { note = MISSING_FILE_NOTE, fallbackText = '' } = {}) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((m) => {
    if (!m || !Array.isArray(m.content) || !m.content.some(isFilePart)) return m;
    const rest = m.content.filter((p) => !isFilePart(p));
    const extra = [String(fallbackText || '').trim(), String(note || '').trim()].filter(Boolean).join('\n\n');
    if (rest.every((p) => p && p.type === 'text' && typeof p.text === 'string')) {
      const text = rest.map((p) => p.text).filter(Boolean).join('\n\n');
      return { ...m, content: [text, extra].filter(Boolean).join('\n\n') };
    }
    return { ...m, content: extra ? [...rest, { type: 'text', text: extra }] : rest };
  });
}
// 只在调用方显式要（fileFallback）时兜底：读文件本身就是目的的调用（记忆文件抽取等）去掉文件就没意义，照旧如实失败。
// 带 billing 预占（dispatch）不重试：一次预占一次派发（与型号降级同口径）。
function missingFileRetryWorthy(options, failure) {
  if (!options || !options.fileFallback || options.dispatch) return false;
  if (options.signal && options.signal.aborted) return false;
  if (!hasFileContentPart(options.messages)) return false;
  return !!failure && Number(failure.status) === 400 && isMissingFileError(failure.message);
}
function fileFallbackMessages(options) {
  const fb = options.fileFallback && typeof options.fileFallback === 'object' ? options.fileFallback : {};
  return stripFileParts(options.messages, { fallbackText: typeof fb.text === 'string' ? fb.text : '' });
}
// 选模型：显式 model 优先；否则服务端工具用 flash，带文件引用也用 flash，其余仍走 CHAT_MODEL。
export function modelForRequest({ model, messages, suiteNames = null } = {}) {
  if (model) return model;
  if (suiteNames) return SUITE_MODEL;
  return hasFileContentPart(messages) ? FILES_MODEL : CHAT_MODEL;
}

// 参数归一：接受 ['deepseek_web_search'] / [{type:'deepseek_read_url'}] / 单个字符串；非法名显式失败（不外呼）。
export function normalizeSuiteToolNames(input) {
  if (input === undefined || input === null) return { ok: true, names: null };
  if (typeof input === 'boolean') return { ok: false, code: 'llm.invalid_suite_tools', message: 'suiteTools 需要工具名数组，不接受布尔值' };
  const list = Array.isArray(input) ? input : [input];
  const names = [];
  for (const raw of list) {
    const name = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' ? raw.type || raw.name : '');
    if (!SUITE_TOOL_SET.has(name)) {
      return { ok: false, code: 'llm.invalid_suite_tools', message: '未知服务端工具：' + String(name || raw) + '（只支持 ' + SUITE_TOOL_NAMES.join('/') + '）' };
    }
    if (!names.includes(name)) names.push(name);
  }
  if (!names.length) return { ok: false, code: 'llm.invalid_suite_tools', message: 'suiteTools 不能是空数组' };
  return { ok: true, names };
}

function httpUrl(value) {
  const raw = String(value || '').trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch { return ''; }
}
function clip(value, max) {
  const s = String(value == null ? '' : value);
  return s.length > max ? s.slice(0, max) : s;
}

// 搜索结果（展示字段）归一：URL 去重、条数与文本截断；sources 只用于展示，不参与回传。
export function normalizeSuiteSources(list) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(list) ? list : []) {
    const url = httpUrl(s && s.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      url,
      title: clip(s.title, 300),
      snippet: clip(s.snippet, 500),
      siteName: s.site_name == null ? '' : clip(s.site_name, 120),
      pageAge: s.published_at == null && s.page_age == null ? '' : clip(s.published_at ?? s.page_age, 80),
      ...(s.image_url ? { imageUrl: httpUrl(s.image_url) || '' } : {}),
    });
    if (out.length >= 20) break;
  }
  return out;
}

// server_tool_calls（Chat Completions 扩展）→ 扁平调用列表：一次调用 = 一个 server_tool_use + 结果。
// 保留 id/type/kind/action/status/page/signature/error——signature 是阅读链接网页的唯一载体，多轮必须原样回传。
export function normalizeServerToolCalls(steps) {
  const calls = [];
  const stepList = Array.isArray(steps) ? steps : [];
  for (let i = 0; i < stepList.length; i += 1) {
    const step = stepList[i] && typeof stepList[i] === 'object' ? stepList[i] : {};
    const list = Array.isArray(step.calls) ? step.calls : [];
    for (let j = 0; j < list.length; j += 1) {
      const call = list[j] && typeof list[j] === 'object' ? list[j] : {};
      const action = call.action && typeof call.action === 'object' ? call.action : {};
      const page = call.page && typeof call.page === 'object'
        ? { url: httpUrl(call.page.url), title: clip(call.page.title, 300), publishedAt: call.page.published_at == null ? '' : clip(call.page.published_at, 80) }
        : null;
      calls.push({
        id: clip(call.id, 128),
        stepIndex: Number.isInteger(call.index) ? call.index : j,
        callIndex: j,
        step: i,
        name: SUITE_TOOL_SET.has(call.type) ? call.type : clip(call.type, 64),
        kind: clip(call.kind, 40),
        action: {
          type: clip(action.type, 40),
          ...(action.url ? { url: httpUrl(action.url) || clip(action.url, 2048) } : {}),
          ...(Array.isArray(action.queries) ? { queries: action.queries.slice(0, 16).map((q) => clip(q, 200)) } : {}),
          ...(action.pattern ? { pattern: clip(action.pattern, 200) } : {}),
        },
        status: call.status === 'failed' ? 'failed' : 'completed',
        ...(call.error ? { error: clip((call.error && call.error.code) || call.error, 80) } : {}),
        sources: normalizeSuiteSources(call.sources),
        page,
        signature: typeof call.signature === 'string' ? call.signature : '',
      });
      if (calls.length >= SUITE_MAX_CALLS) return calls;
    }
  }
  return calls;
}

// 引用（annotations.url_citation）→ 前端可直接展示的 citations：
// start_index/end_index 按 content 的 Unicode 码点计数（文档口径），据此截 citedText；
// 标题缺失时用 URL；同 URL 同区间只保留一条。
export function normalizeSuiteCitations(message, calls = []) {
  const content = typeof (message && message.content) === 'string' ? message.content : '';
  const chars = [...content];
  const display = new Map();
  for (const call of Array.isArray(calls) ? calls : []) {
    for (const s of Array.isArray(call.sources) ? call.sources : []) {
      if (!display.has(s.url)) display.set(s.url, { title: s.title, siteName: s.siteName, publishedAt: s.pageAge });
    }
    if (call.page && call.page.url && !display.has(call.page.url)) {
      display.set(call.page.url, { title: call.page.title, siteName: '', publishedAt: call.page.publishedAt });
    }
  }
  const out = [];
  const seen = new Set();
  for (const ann of Array.isArray(message && message.annotations) ? message.annotations : []) {
    const c = ann && ann.type === 'url_citation' ? ann.url_citation : null;
    const url = httpUrl(c && c.url);
    if (!url) continue;
    const start = Number.isInteger(c.start_index) && c.start_index >= 0 ? c.start_index : null;
    const end = Number.isInteger(c.end_index) && c.end_index >= start ? c.end_index : null;
    const key = url + '|' + start + '|' + end;
    if (seen.has(key)) continue;
    seen.add(key);
    const meta = display.get(url) || null;
    out.push({
      type: 'web_search_result_location',
      url,
      title: clip((c && c.title) || (meta && meta.title) || url, 300),
      startIndex: start,
      endIndex: end,
      ...(start != null && end != null ? { citedText: chars.slice(start, end).join('') } : {}),
      ...(meta && meta.siteName ? { siteName: meta.siteName } : {}),
      ...(meta && meta.publishedAt ? { publishedAt: meta.publishedAt } : {}),
    });
    if (out.length >= SUITE_MAX_CITATIONS) break;
  }
  return out;
}

// 多轮回传的持久化压缩：默认原样保存（含每一步 reasoning_content 与 signature）；
// 超出单条消息上限时才剥掉思考文本（不影响 signature/kind 还原网页），再超则只保留最近若干步。
export function compactServerToolCalls(steps) {
  if (!Array.isArray(steps) || !steps.length) return [];
  const size = (value) => { try { return JSON.stringify(value).length; } catch { return Infinity; } };
  if (size(steps) <= SUITE_CALLS_JSON_CAP) return steps;
  let slim = steps.map((step) => {
    if (!step || typeof step !== 'object') return step;
    const { reasoning_content, ...rest } = step;
    return rest;
  });
  while (slim.length > 1 && size(slim) > SUITE_CALLS_JSON_CAP) slim = slim.slice(1);
  return slim;
}
export function suiteCallsPersistable(steps) {
  const compact = compactServerToolCalls(steps);
  return JSON.stringify(compact).length <= SUITE_CALLS_JSON_CAP ? compact : [];
}
export function suiteCitationsPersistable(citations) {
  if (!Array.isArray(citations) || !citations.length) return [];
  const slim = citations.slice(0, SUITE_MAX_CITATIONS).map((c) => ({
    url: httpUrl(c && c.url),
    title: clip(c && c.title, 300),
    ...(Number.isInteger(c && c.startIndex) ? { startIndex: c.startIndex } : {}),
    ...(Number.isInteger(c && c.endIndex) ? { endIndex: c.endIndex } : {}),
    ...(c && typeof c.citedText === 'string' && c.citedText ? { citedText: clip(c.citedText, 500) } : {}),
    ...(c && c.siteName ? { siteName: clip(c.siteName, 120) } : {}),
  })).filter((c) => c.url);
  return JSON.stringify(slim).length <= SUITE_CITATIONS_CAP ? slim : [];
}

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

// ---- 失败诊断（2026-12-17 P0：生产聊天连续 400，服务日志只记了状态码，无法定位）----
// 只记「请求形状 + 供应商错误摘要」，绝不记消息正文/工具参数/密钥：
//   request：model / stream / thinking / effort / tools 个数与名字 / tool_choice / response_format / max_tokens /
//            消息条数、角色序列（末 12 条，a+tc=带 tool_calls，a+rc=带 reasoning_content，u+f=含文件块）、文件块个数、总字符数；
//   error：DeepSeek 错误 JSON 的 type/code/param/message（message 截 240 字）；非 JSON 时截前 160 字。
export function requestShapeForLog(body) {
  const b = body && typeof body === 'object' ? body : {};
  const msgs = Array.isArray(b.messages) ? b.messages : [];
  const roleOf = (m) => {
    if (!m || typeof m !== 'object') return '?';
    const r = String(m.role || '?')[0];
    const tags = [];
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) tags.push('tc');
    if (typeof m.reasoning_content === 'string') tags.push('rc');
    if (Array.isArray(m.content) && m.content.some((p) => p && p.type && p.type !== 'text')) tags.push('f');
    if (m.server_tool_calls) tags.push('st');
    if (m.content === null || m.content === '' ) tags.push('empty');
    return tags.length ? r + '+' + tags.join('+') : r;
  };
  let chars = 0;
  let fileParts = 0;
  for (const m of msgs) {
    if (!m) continue;
    if (typeof m.content === 'string') chars += m.content.length;
    else if (Array.isArray(m.content)) for (const p of m.content) { if (p && typeof p.text === 'string') chars += p.text.length; if (p && p.type && p.type !== 'text') fileParts += 1; }
  }
  const tools = Array.isArray(b.tools) ? b.tools : [];
  return {
    model: b.model || null, stream: b.stream === true, thinking: (b.thinking && b.thinking.type) || null, effort: b.reasoning_effort || null,
    tools: tools.length, toolNames: tools.map((t) => (t && t.function && t.function.name) || (t && t.type) || '?').slice(0, 40),
    toolChoice: typeof b.tool_choice === 'string' ? b.tool_choice : (b.tool_choice ? 'object' : null),
    responseFormat: (b.response_format && b.response_format.type) || null, maxTokens: b.max_tokens ?? null,
    messages: msgs.length, roles: msgs.slice(-12).map(roleOf).join(','), fileParts, chars,
  };
}
export function providerErrorForLog(message) {
  const text = String(message || '').replace(/^DeepSeek(?: stream failed: DeepSeek)? \d{3}: /, '');
  try {
    const j = JSON.parse(text);
    const e = (j && j.error) || j || {};
    return { type: e.type || null, code: e.code ?? null, param: e.param ?? null, message: String(e.message || '').replace(/\s+/g, ' ').slice(0, 240) };
  } catch { return { raw: text.replace(/\s+/g, ' ').slice(0, 160) }; }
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
// 超时 → provider_timeout（可重试、不是取消）；网络类 → request_not_sent（可重发）；取消类 → cancelled；其余 → provider_error。
// 顺序很重要：AbortSignal.timeout 的错误文本同时含 "aborted" 与 "timeout"，
// 必须先判超时，否则又会落回 cancelled（=「已停止生成」）。
function classifyTransportError(error) {
  const message = String((error && error.message) || error || '');
  if ((error && (error.name === 'TimeoutError' || error.code === 'ETIMEDOUT')) || /timeout|timed out/i.test(message)) return 'provider_timeout';
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|socket|network/i.test(message)) return 'request_not_sent';
  if (/cancelled|aborted/i.test(message)) return 'cancelled';
  return 'provider_error';
}
function timeoutFault(ms) {
  return providerFault('provider_timeout', timeoutText(ms));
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
// breaker=false（降级试一次）：不重试、不记成功也不记失败——熔断统计只代表主型号的健康信号，
// 次级型号成功不等于主型号恢复，绝不能因此把熔断清零。
async function callWithRetry(run, { signal, dispatch, breaker = true }) {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      const result = await run();
      if (breaker) circuitRecordSuccess();
      return result;
    } catch (error) {
      if (error instanceof BillingDispatchError || (signal && signal.aborted)) throw error;
      const fault = (error && typeof error.code === 'string' && error.code !== '')
        ? error
        : providerFault(classifyTransportError(error), String((error && error.message) || error));
      const decision = classifyRetry({ error: fault, attempt });
      if (decision.retry && !dispatch && breaker) {
        const delay = retryDelayForAttempt(attempt);
        if (delay > 0) console.warn(`[llm] retry attempt ${attempt + 1}/${MAX_ATTEMPTS} after ${fault.code}（${delay}ms 退避）`);
        await sleep(delay, signal);
        continue;
      }
      // 熔断按「逻辑请求」计一次失败（2026-12-10 稳定性线）：
      // 一条消息内部的重试（最多 3 次）不再各计一次，否则单条消息连撞 3 次 429/5xx
      // 就会把全站熔断 30s。计数放在重试环退出处：中途重试成功则清零、不计失败。
      if (breaker && circuitCountsAsFailure(fault.code)) circuitRecordFailure();
      if (attempt > 1) fault.attempts = attempt;
      throw fault;
    }
  }
}

async function callDeepSeek(body, guard, dispatch) {
  const url = `${BASE}/chat/completions`;
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
    signal: guard.signal,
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

/**
 * Non-streaming completion.
 * tools: OpenAI-style function tool definitions.
 * suiteTools: 官方服务端工具（deepseek_web_search / deepseek_read_url）——与 tools 互斥、与 json/outputSchema 互斥；
 *   声明后请求体只带服务端工具且不发 tool_choice（文档：tool_choice 不能指定这两个工具），响应解析出 suite.calls/citations。
 * outputSchema: 客户端结构化契约（见上）。
 * fallbackModel: 本次调用显式指定的次级型号（缺省按角色读 FALLBACK_MODEL_MATRIX）；仅开关打开时生效。
 */
export async function complete(options = {}) {
  const first = await completeModel(options);
  if (first.ok !== false || !missingFileRetryWorthy(options, first)) return first;
  console.warn('[llm] file reference missing; retrying once without file parts');
  const retry = await completeModel({ ...options, messages: fileFallbackMessages(options), fileFallback: null });
  return { ...retry, fileFallback: { reason: 'file_missing', retried: true, ...(retry.ok === false ? { failed: true } : {}) } };
}

async function completeModel(options = {}) {
  const result = await completeOnce(options);
  const effectiveModel = modelForRequest({ model: options.model, messages: options.messages, suiteNames: normalizeSuiteToolNames(options.suiteTools).names });
  const plan = fallbackEligible({ options, result, effectiveModel });
  if (!plan) return result;
  const started = Date.now();
  let fallback;
  try {
    fallback = await completeOnce({ ...options, model: plan.model, dispatch: null, fallbackModel: null, __fallbackAttempt: true });
  } catch (error) {
    // completeOnce 契约是「不抛、返回结构化失败」；防御性兜底：抛错也如实报，不伪装成功。
    fallback = { ok: false, code: (error && error.code) || 'provider_error', message: String((error && error.message) || error), mocked: false, content: '', toolCalls: [], usage: {} };
  }
  const ms = Date.now() - started;
  if (fallback.ok === false) {
    reportFallback({ plan, ok: false, ms });
    return {
      ...result,
      fallback: { from: plan.from, to: plan.model, role: plan.role, reason: plan.reason, attempted: true, failed: true, fallbackCode: fallback.code || 'provider_error' },
      message: String(result.message || 'provider_error') + '；备用型号 ' + plan.model + ' 也没成功：' + String(fallback.message || fallback.code || 'provider_error').slice(0, 200),
    };
  }
  reportFallback({ plan, ok: true, ms, usage: fallback.usage });
  return { ...fallback, fallback: { from: plan.from, to: plan.model, role: plan.role, reason: plan.reason, attempted: true } };
}

async function completeOnce({ messages, tools, toolChoice, json = false, model, temperature = 0.6, signal, maxTokens, dispatch = null, thinking = THINKING_ENABLED, thinkingEffort = THINKING_EFFORT_DEFAULT, outputSchema = null, suiteTools = null, fallbackModel = null, __fallbackAttempt = false }) {
  const schemaContract = validateOutputSchema(outputSchema);
  if (!schemaContract.ok) {
    // 非法结构化契约：显式失败，先于门禁、绝不静默 mock（失败不能被伪装成成功）。
    return { ok: false, code: schemaContract.code, message: schemaContract.message, mocked: false, content: '', toolCalls: [], usage: {} };
  }
  const suiteContract = normalizeSuiteToolNames(suiteTools);
  if (!suiteContract.ok) {
    return { ok: false, code: suiteContract.code, message: suiteContract.message, mocked: false, content: '', toolCalls: [], usage: {} };
  }
  const suiteNames = suiteContract.names;
  // 服务端工具与普通 function tools 混用会被供应商 400 拒绝：在发请求前显式失败（fail-closed，不外呼）。
  if (suiteNames && Array.isArray(tools) && tools.length) {
    return { ok: false, code: 'llm.suite_tools_conflict', message: '官方服务端工具不能与普通 tools 混用（声明了 suiteTools 就不能再传 tools）', mocked: false, content: '', toolCalls: [], usage: {} };
  }
  // 同理：声明服务端工具的请求 response_format 必须为 text（json/outputSchema 会带 json_object，供应商 400）。
  if (suiteNames && (json || outputSchema)) {
    return { ok: false, code: 'llm.suite_tools_conflict', message: '官方服务端工具轮次不支持 json/outputSchema（response_format 必须为 text）', mocked: false, content: '', toolCalls: [], usage: {} };
  }
  // 服务端工具必须用 deepseek-flash（文档口径）；带官方文件引用的轮次也必须用 deepseek-flash
  // （deepseek-chat 不接受 file 块）。调用方没显式给 model 时自动选，其余路径仍用 CHAT_MODEL。
  const effectiveModel = modelForRequest({ model, messages, suiteNames });
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) return mockComplete({ messages, json: json || !!outputSchema });
  // ② 熔断入口（真实路径）：open/半开未过 → 显式 provider_error；不计数、不碰 billing 预占。
  // 取消优先于熔断：aborted 信号照旧走 fetch 中止路径 → cancelled（契约 ④ 不变）。
  const trip = (__fallbackAttempt || (signal && signal.aborted)) ? null : circuitCheck();
  if (trip) {
    return { ok: false, code: trip.code, message: trip.message, mocked: false, content: '', toolCalls: [], usage: {}, circuit: trip.circuit };
  }
  let body = { model: effectiveModel, messages, temperature, stream: false };
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (suiteNames) {
    // 只声明服务端工具；tool_choice 一律不发（服务端工具不能被指定，模型自行判断是否联网）。
    body.tools = suiteNames.map((name) => ({ type: name }));
  } else if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = toolChoice || 'auto';
  }
  if (json) body.response_format = { type: 'json_object' };
  body = applyThinking(body, { messages, thinking, thinkingEffort });
  if (outputSchema) body = applyOutputSchema(body, body.messages, outputSchema.schema);
  const guard = createRequestGuard(COMPLETE_TIMEOUT_MS, signal);
  try {
    // ③ retryPolicy 接线：429/502/503/504 + request_not_sent 自动重试（带 dispatch 不重放）
    const data = await callWithRetry(() => callDeepSeek(body, guard, dispatch), { signal, dispatch, breaker: !__fallbackAttempt });
    // Chat Completions 的生成失败以 200 + error 结束（文档「生成失败」）：显式失败，不当作空回复成功。
    if (suiteNames && data && data.error) {
      throw providerFault('provider_error', 'DeepSeek: ' + String((data.error && data.error.message) || JSON.stringify(data.error)).slice(0, 300));
    }
    if (!__fallbackAttempt) observations.publish(data.error || !data.choices?.[0]?.message ? 'unavailable' : 'ok');
    const msg = data.choices?.[0]?.message || {};
    const calls = suiteNames ? normalizeServerToolCalls(msg.server_tool_calls) : [];
    const suite = suiteNames ? {
      requested: suiteNames,
      calls,
      citations: normalizeSuiteCitations(msg, calls),
      serverToolCalls: suiteCallsPersistable(msg.server_tool_calls),
    } : null;
    return {
      content: msg.content || '',
      reasoning: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
      toolCalls: msg.tool_calls || [],
      usage: data.usage || {},
      mocked: false,
      ...(suite ? { suite } : {}),
    };
  } catch (e) {
    // ④ 取消语义独立于失败：abort 不是 provider_error，调用方不得把取消记为成功回复
    if (signal && signal.aborted) {
      return { ok: false, code: 'cancelled', message: 'request cancelled', mocked: false, content: '', toolCalls: [], usage: {} };
    }
    if (e instanceof BillingDispatchError) {
      return { ok: false, code: e.code, message: e.message, mocked: false, content: '', toolCalls: [], usage: {} };
    }
    if (!__fallbackAttempt) observeFailure(e, guard);
    // 超时是「本轮没等到模型」，不是取消：显式 provider_timeout + 人话文案（retryable），
    // 绝不落回 cancelled（否则前端显示「已停止生成」）。
    if (guard.timedOut()) {
      console.error('[llm] provider timeout:', COMPLETE_TIMEOUT_MS + 'ms');
      return { ok: false, code: 'provider_timeout', message: timeoutText(COMPLETE_TIMEOUT_MS), retryable: true, mocked: false, content: '', toolCalls: [], usage: {} };
    }
    // 真实调用失败（含熔断外呼失败/重试耗尽）：显式失败，绝不静默回退 mock（失败不能被伪装成成功）
    console.error('[llm] provider error:', Number(e.status) || 'transport', JSON.stringify({ error: providerErrorForLog(e && e.message), request: requestShapeForLog(body) }));
    const failure = { ok: false, code: 'provider_error', message: String((e && e.message) || e), mocked: false, content: '', toolCalls: [], usage: {} };
    if (e && Number.isInteger(e.status)) failure.status = e.status;
    if (e && Number.isInteger(e.attempts) && e.attempts > 1) failure.attempts = e.attempts;
    return failure;
  }
}

/**
 * Streaming text completion; yields deltas. 思考增量走 onReasoning 回调，不进正文。
 * 模型降级链（G2，开关 TOMORROW_MODEL_FALLBACK 默认关）：主型号在建连阶段失败（还没吐出任何正文）
 * 且属 429/5xx/传输未发出/熔断打开时，用同供应商次级型号再试一次；失败仍如实抛错（带 fallback 元数据）。
 * 流已建立/已吐字后绝不换型号重放（否则用户会看到重复正文）；带 billing 预占/官方服务端工具/文件引用轮次不降级。
 */
export async function* streamText(options = {}) {
  if (!options.fileFallback || options.dispatch || !hasFileContentPart(options.messages)) {
    yield* streamTextModel(options);
    return;
  }
  let yielded = false;
  try {
    for await (const delta of streamTextModel(options)) {
      yielded = true;
      yield delta;
    }
    return;
  } catch (error) {
    // 只在还没吐出任何正文时重试（建连阶段的 400），否则用户会看到重复正文。
    if (yielded || !missingFileRetryWorthy(options, error)) throw error;
  }
  console.warn('[llm] file reference missing; retrying stream once without file parts');
  yield* streamTextModel({ ...options, messages: fileFallbackMessages(options), fileFallback: null });
}

async function* streamTextModel(options = {}) {
  const effectiveModel = modelForRequest({ model: options.model, messages: options.messages });
  const plan = (modelFallbackEnabled() && !options.__fallbackAttempt && !options.dispatch
    && !(options.signal && options.signal.aborted) && !hasFileContentPart(options.messages))
    ? (() => {
        const chosen = fallbackModelFor({ model: effectiveModel, explicit: options.fallbackModel });
        return chosen && chosen.model !== effectiveModel ? { ...chosen, from: effectiveModel } : null;
      })()
    : null;
  if (!plan) {
    yield* streamTextOnce(options);
    return;
  }
  let yielded = false;
  let primaryError = null;
  try {
    for await (const delta of streamTextOnce(options)) {
      yielded = true;
      yield delta;
    }
    return;
  } catch (error) {
    primaryError = error;
  }
  if (yielded || (options.signal && options.signal.aborted) || primaryError instanceof BillingDispatchError
      || !fallbackWorthy({ code: primaryError && primaryError.code, circuit: primaryError && primaryError.circuit, status: primaryError && primaryError.status, attempts: primaryError && primaryError.attempts })) {
    throw primaryError;
  }
  const started = Date.now();
  const reason = primaryError && primaryError.circuit ? 'circuit_' + primaryError.circuit : ((primaryError && primaryError.code) || 'provider_error');
  let fallbackYielded = false;
  let fallbackUsage = null;
  try {
    for await (const delta of streamTextOnce({
      ...options, model: plan.model, dispatch: null, fallbackModel: null, __fallbackAttempt: true,
      ...(options.onUsage ? { onUsage: (usage) => { fallbackUsage = usage; try { options.onUsage(usage); } catch { /* 上游记账失败不阻断 */ } } } : {}),
    })) {
      fallbackYielded = true;
      yield delta;
    }
    reportFallback({ plan: { ...plan, reason }, ok: true, ms: Date.now() - started, usage: fallbackUsage });
  } catch (fallbackError) {
    reportFallback({ plan: { ...plan, reason }, ok: false, ms: Date.now() - started });
    const error = fallbackError instanceof Error ? fallbackError : new Error(String(fallbackError));
    error.fallback = {
      from: plan.from, to: plan.model, role: plan.role,
      reason,
      attempted: true, failed: true, fallbackCode: (fallbackError && fallbackError.code) || 'provider_error',
    };
    error.primary = { code: (primaryError && primaryError.code) || null, message: String((primaryError && primaryError.message) || primaryError || '').slice(0, 300) };
    if (fallbackYielded) error.partial = true;
    throw error;
  }
}

async function* streamTextOnce({ messages, model, temperature = 0.6, signal, maxTokens, dispatch = null, onUsage, requireReceipt = false, thinking = THINKING_ENABLED, thinkingEffort = THINKING_EFFORT_DEFAULT, onReasoning = null, fallbackModel = null, __fallbackAttempt = false }) {
  if (signal && signal.aborted) return; // ④ 已取消：0 增量（真实/mock 路径一致）
  if (!gate(CAP.REAL_MODEL).ok || !hasKey()) {
    yield* mockStream(messages, signal);
    return;
  }
  // 与 complete 同口径：带 file part 的流式回答自动走 deepseek-flash（deepseek-chat 不接受文件块）。
  const effectiveModel = modelForRequest({ model, messages });
  // ② 熔断入口（真实路径）：断开即抛 provider_error——零外呼、不碰 billing 预占。
  const trip = __fallbackAttempt ? null : circuitCheck();
  if (trip) {
    throw Object.assign(new Error(trip.message), { code: trip.code, circuit: trip.circuit });
  }
  const url = `${BASE}/chat/completions`;
  const body = applyThinking(
    { model: effectiveModel, messages, temperature, stream: true, ...(onUsage ? { stream_options: { include_usage: true } } : {}), ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }) },
    { messages, thinking, thinkingEffort },
  );
  const guard = createRequestGuard(STREAM_TIMEOUT_MS, signal);
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
    signal: guard.signal,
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
    }, { signal, dispatch, breaker: !__fallbackAttempt });
  } catch (error) {
    if (error instanceof BillingDispatchError || (signal && signal.aborted)) throw error;
    if (!__fallbackAttempt) observeFailure(error, guard);
    // 建连阶段超时（流未建立）：同样是「模型没在 deadline 内响应」，给可重试的 provider_timeout。
    if (guard.timedOut()) {
      console.error('[llm] stream connect timeout:', STREAM_TIMEOUT_MS + 'ms');
      throw timeoutFault(STREAM_TIMEOUT_MS);
    }
    // 真实流式失败：抛错，不回退 mock（失败不能被伪装成成功）。P0 诊断：此前流式建连失败完全不落日志。
    console.error('[llm] stream provider error:', Number(error && error.status) || 'transport', JSON.stringify({ error: providerErrorForLog(error && error.message), request: requestShapeForLog(body) }));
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
      if (!__fallbackAttempt) observations.publish('ok');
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
    if (error instanceof BillingDispatchError || (signal && signal.aborted)) throw error;
    if (!__fallbackAttempt) observeFailure(error, guard);
    // 流读取阶段超时：不判 cancelled，也不计熔断（deadline 是我们自己的预算，可能是上下文偏大）。
    if (guard.timedOut()) {
      console.error('[llm] stream read timeout:', STREAM_TIMEOUT_MS + 'ms');
      throw timeoutFault(STREAM_TIMEOUT_MS);
    }
    const code = (error && typeof error.code === 'string' && error.code) || classifyTransportError(error);
    if (!__fallbackAttempt && circuitCountsAsFailure(code)) circuitRecordFailure();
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
