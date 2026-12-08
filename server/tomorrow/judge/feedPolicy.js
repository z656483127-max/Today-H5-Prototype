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

// P0-5：12 类原因归因到内容/相关性（action=skip）时，该主题本次不推——但保持可撤回：
// 反馈记录删除后 signals 消失，这里自然恢复原判定。
function skipForFeedback(item, attribution) {
  const label = attribution && attribution.label ? attribution.label : '内容有问题';
  const text = '反馈回流：你反馈过该主题「' + label + '」→ 本次不推（删掉反馈即恢复）';
  return {
    ...item,
    decision: 'skip',
    reason: (item.reason ? item.reason + '；' : '') + text,
    judgment: {
      ...item.judgment, decision: 'skip', verdict: 'drop',
      reasons: [...item.judgment.reasons,
        { code: 'feedback_reason_skip', role: 'modifier', text, revocable: true,
          ...(attribution ? { attribution: { axis: attribution.axis, label: attribution.label, codes: attribution.codes } } : {}) }],
    },
  };
}

// Both final checks operate in the established feed order. Count the final verdicts.
// downgradeIds: Set(id)（老口径 not_interested → 降一档）；skipIds: Map(id → attribution)（P0-5 原因码归因到
// 内容/相关性 → 不推）。两个集合都由 readModels/feed.js 从同一反馈快照算出来，互不重复。
export function finalizeFeed(rankedItems, state, downgradeIds, skipIds = new Map()) {
  const adjusted = rankedItems.map(item => {
    if (skipIds.has(item.id) && !item.suppressed) return skipForFeedback(item, skipIds.get(item.id));
    return downgradeIds.has(item.id) ? downgradeForFeedback(item) : item;
  });
  const guarded = applyFeedGuards(adjusted);
  const items = guarded.items.map(item => {
    const judgment = item.judgment;
    if (item.decision === judgment.decision) return item;
    return { ...item, judgment: { ...judgment, decision: item.decision, verdict: 'reform', form: 'one',
      reasons: [...judgment.reasons, { code: 'risk_filter', role: 'modifier', text: item.safety.note, revocable: false }] } };
  });
  return { items, judgment: { ...state, ...summarizeFeed(items) }, guards: guarded.summary };
}
