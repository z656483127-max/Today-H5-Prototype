import { summarizeFeed } from './decide.js';
import { applyFeedGuards } from '../riskGuards.js';

const DOWNGRADE_TEXT = '反馈回流：你最近对该主题说过「不要」→ 已降档（可撤回）';

function downgradeForFeedback(item) {
  // A card already narrowed by the topic shadow keeps its existing form and reason.
  if (item.decision !== 'give_now') return item;
  return {
    ...item,
    decision: 'give_brief',
    reason: (item.reason ? item.reason + '；' : '') + DOWNGRADE_TEXT,
    judgment: {
      ...item.judgment, decision: 'give_brief', verdict: 'reform', form: 'one',
      reasons: [...item.judgment.reasons,
        { code: 'feedback_downgrade', role: 'modifier', text: DOWNGRADE_TEXT, revocable: true }],
    },
  };
}

// Both final checks operate in the established feed order. Count the final verdicts.
export function finalizeFeed(rankedItems, state, downgradeIds) {
  const adjusted = rankedItems.map(item => downgradeIds.has(item.id) ? downgradeForFeedback(item) : item);
  const guarded = applyFeedGuards(adjusted);
  const items = guarded.items.map(item => {
    const judgment = item.judgment;
    if (item.decision === judgment.decision) return item;
    return { ...item, judgment: { ...judgment, decision: item.decision, verdict: 'reform', form: 'one',
      reasons: [...judgment.reasons, { code: 'risk_filter', role: 'modifier', text: item.safety.note, revocable: false }] } };
  });
  return { items, judgment: { ...state, ...summarizeFeed(items) }, guards: guarded.summary };
}
