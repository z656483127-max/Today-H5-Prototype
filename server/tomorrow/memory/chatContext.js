import { chatBudget, estimateTextTokens, fitInputBudget } from '../../ports/contextBudget.js';
import { escapedBytesOf, P6_MAX_BYTES, truncateMiddle } from '../textTruncate.js';

// S1（cc 2026-12-07，对标 Today）：聊天窗口按 Today 同档 200k（可配），token 按 DeepSeek 实测校准（见 ports/contextBudget.js）。
// 预算在调用时读取（环境变量可在测试/部署时调整）。
const budgetNow = () => chatBudget();
const empty = { text: '', included: [], stats: { residentCount:0, indexCount:0, indexOmitted:0, retrievedCount:0, bytes:0, truncated:false } };
const estimatedToolTokens = (tools) => tools?.length ? estimateTextTokens(JSON.stringify(tools)) : 0;
const withSystem = (persona, memory, tail) => [persona, memory, tail].filter(Boolean).join('\n\n');
const fit = (system, history, limit) => fitInputBudget({ messages: [{ role:'system', content:system }, ...history], inputBudget:limit, tokensOf: estimateTextTokens });

// P0-2 水位显示（对齐 3.0 a_server.py:103 water_level 显示口径）：fit 完成后记录最近一次上下文水位，
// 供 health detail / 前端 chip 只读（纯内存，不落盘、不开库）。
let lastWater = null;
export function readLastContextWater() { return lastWater; }

// P6 强制截断：下游（lib/llm 请求体）读到的 messages 每条 content 必须 escapedBytesOf ≤ 1MiB。
// 预算裁剪（fitInputBudget）只按 token 取舍，不保证单条 ≤1MiB；拼装后的 system 整体在此兜底截断。
function truncateMessages(messages) {
  const items = [];
  const truncatedMessages = messages.map((message, index) => {
    if (!message || typeof message.content !== 'string') return message;
    const escaped = escapedBytesOf(message.content);
    if (escaped <= P6_MAX_BYTES) return message;
    const cut = truncateMiddle(message.content, P6_MAX_BYTES);
    if (!cut.truncated) return message;
    items.push({ path: 'messages[' + index + '].content', keptBytes: cut.keptBytes, droppedBytes: escaped - cut.keptBytes });
    return { ...message, content: cut.text };
  });
  return { messages: truncatedMessages, items };
}

// tail（B2 cc 2026-12-08）：本轮引导等易变段，放在记忆段之后——system 按稳定性排（人格 → 常驻 → 索引 → 本轮），前缀缓存命中更多
export function fitChatContext({ persona, history, memory, tools, tail = '' }) {
  const { inputBudget, maxOutput } = budgetNow();
  const limit = inputBudget - estimatedToolTokens(tools);
  const full = memory ?? empty;
  let selected = full;
  let mode = memory ? 'full' : 'none';
  let attempt = fit(withSystem(persona, full.text, tail), history, limit);
  let reason = memory ? (full.stats.truncated ? 'memory_section_limit' : null) : 'memory_unavailable';
  if (memory && (!attempt.ok || attempt.trimmed.length < history.length + 1)) {
    const lean = fit(withSystem(persona, memory.lean.text, tail), history, limit);
    if (lean.ok) {
      selected = memory.lean;
      mode = 'lean';
      reason = 'context_budget';
      attempt = lean;
    }
  }
  if (!attempt.ok && memory) {
    selected = empty;
    mode = 'none';
    reason = 'context_budget';
    attempt = fit(withSystem(persona, null, tail), history, limit);
  }
  if (!attempt.ok) return { ok: false, code: 'chat.context_budget_exceeded' };
  const omittedMessages = history.length + 1 - attempt.trimmed.length;
  reason ??= omittedMessages ? 'context_budget' : null;
  const truncated = truncateMessages(attempt.trimmed);
  const waterTokens = attempt.estimatedTokens + estimatedToolTokens(tools);
  const waterPct = Math.min(100, Math.round((waterTokens / Math.max(1, inputBudget)) * 100));
  lastWater = {
    tokens: waterTokens,
    limit: inputBudget,
    pct: waterPct,
    level: waterPct >= 95 ? 'danger' : waterPct >= 85 ? 'warn' : 'safe',
    at: Date.now(),
  };
  return {
    ok: true,
    messages: truncated.messages,
    ...(truncated.items.length ? { truncation: { truncated: true, count: truncated.items.length, items: truncated.items } } : {}),
    included: selected.included,
    maxTokens: maxOutput,
    memories: { ...selected.stats, mode, fallbackApplied: !!reason, fallbackReason:reason,
      budget: { estimatedInputTokens: attempt.estimatedTokens + estimatedToolTokens(tools), inputTokenLimit:inputBudget, reservedOutputTokens:maxOutput, omittedMessages } },
  };
}

export function fitToolFollowUp(messages, toolContext) {
  const [system, ...history] = messages;
  const followUp = fit(withSystem(system.content, null, toolContext), history, budgetNow().inputBudget);
  return followUp.ok ? followUp.trimmed : null;
}

// H2 主题侧边记忆注入（冻结契约：server/tomorrow/ds-post-conv-spaces.test.mjs）：
// facts = 主题匹配事实（scope='theme' 且 theme===topic）在前 + 全局事实（scope='global'）在后；
// 组内保持存储顺序，只含本 actor、不含其它主题 / 任务 / 过期 / 已删除事实。
// 既有 fitChatContext / fitToolFollowUp 保持不变（g 组护栏）。
import { createMemoryStore } from '../memory.js';
import { eligibleUserFacts } from './factKind.js';

const CHAT_ACTOR_MAX = 200;

export function buildChatContext({ actor, topic } = {}) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > CHAT_ACTOR_MAX) {
    return { ok: false, code: 'chat.invalid_actor', message: 'actor 必须是非空字符串（≤200）' };
  }
  let store;
  try {
    store = createMemoryStore();
  } catch {
    return { ok: false, code: 'chat.storage_error', message: '记忆存储不可读' };
  }
  const readFacts = (scope, theme) => {
    try {
      const listed = theme === undefined
        ? store.list({ actor, scope })
        : store.list({ actor, scope, theme });
      if (!listed || listed.ok !== true || !Array.isArray(listed.items)) return null;
      return listed.items;
    } catch {
      return null;
    }
  };
  const themeFacts = typeof topic === 'string' && topic.trim() ? readFacts('theme', topic.trim()) : [];
  const globalFacts = readFacts('global');
  if (themeFacts === null || globalFacts === null) {
    return { ok: false, code: 'chat.storage_error', message: '记忆存储不可读' };
  }
  // P0-B：侧聊注入只带「懂你层」eligible 事实（system_outcome/meta_test/问句/碎片不进上下文）；
  // certainties:null —— 侧聊仍保留已确认/已陈述/推断里可用的事实，只做类型与质量过滤（不改变既有可见性口径）。
  return { ok: true, facts: eligibleUserFacts([...themeFacts, ...globalFacts], { now: Date.now(), certainties: null }) };
}
