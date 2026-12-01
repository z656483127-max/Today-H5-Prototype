import { computeBudget, estimateTokensFromBytes, fitInputBudget } from '../../ports/contextBudget.js';

// Conservative application budget. Leave room for completion even when legacy tools are available.
const { inputBudget, maxOutput } = computeBudget();
const empty = { text: '', included: [], stats: { residentCount:0, indexCount:0, indexOmitted:0, retrievedCount:0, bytes:0, truncated:false } };
const estimatedToolTokens = (tools) => tools?.length ? estimateTokensFromBytes(Buffer.byteLength(JSON.stringify(tools), 'utf8')) : 0;
const withSystem = (persona, memory, tail) => [persona, memory, tail].filter(Boolean).join('\n\n');
const fit = (system, history, limit) => fitInputBudget({ messages: [{ role:'system', content:system }, ...history], inputBudget:limit });

export function fitChatContext({ persona, history, memory, tools }) {
  const limit = inputBudget - estimatedToolTokens(tools);
  const full = memory ?? empty;
  let selected = full;
  let mode = memory ? 'full' : 'none';
  let attempt = fit(withSystem(persona, full.text), history, limit);
  let reason = memory ? (full.stats.truncated ? 'memory_section_limit' : null) : 'memory_unavailable';
  if (memory && (!attempt.ok || attempt.trimmed.length < history.length + 1)) {
    const lean = fit(withSystem(persona, memory.lean.text), history, limit);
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
    attempt = fit(persona, history, limit);
  }
  if (!attempt.ok) return { ok: false, code: 'chat.context_budget_exceeded' };
  const omittedMessages = history.length + 1 - attempt.trimmed.length;
  reason ??= omittedMessages ? 'context_budget' : null;
  return {
    ok: true,
    messages: attempt.trimmed,
    included: selected.included,
    maxTokens: maxOutput,
    memories: { ...selected.stats, mode, fallbackApplied: !!reason, fallbackReason:reason,
      budget: { estimatedInputTokens: attempt.estimatedTokens + estimatedToolTokens(tools), inputTokenLimit:inputBudget, reservedOutputTokens:maxOutput, omittedMessages } },
  };
}

export function fitToolFollowUp(messages, toolContext) {
  const [system, ...history] = messages;
  const followUp = fit(withSystem(system.content, null, toolContext), history, inputBudget);
  return followUp.ok ? followUp.trimmed : null;
}
