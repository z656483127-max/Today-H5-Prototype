import { pickFeedbackAxes } from './feedbackAxes.js';

// Stable card-feedback codes, independent of message ratings and quality tags.
export const CARD_FEEDBACK_REASONS = Object.freeze({
  incorrect: '内容有误', poor_wording: '表述不清', irrelevant: '与我无关',
  incoherent: '前后不连贯', unsupported_fact: '缺少事实依据', over_selected: '选得过多',
  under_selected: '遗漏重要内容', wrong_urgency_expression: '紧急程度表达不当',
  bug: '功能异常', effect: '效果不佳', unresolved: '问题未解决', non_actionable: '无法据此行动',
});

export function cardFeedbackItem(f) {
  const item = { id: f.feedbackId, kind: f.kind };
  if (Object.hasOwn(CARD_FEEDBACK_REASONS, f.reasonCode)) {
    item.reasonCode = f.reasonCode;
    item.reasonLabel = CARD_FEEDBACK_REASONS[f.reasonCode];
  }
  return { ...item, ...pickFeedbackAxes(f) };
}
