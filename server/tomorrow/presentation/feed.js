import { presentBrief } from './brief.js';
import { cardFeedbackItem } from '../cardFeedbackReasons.js';

export function presentTask(item) {
  return {
    ...item, source: '原文依据：' + item.source,
    brief: presentBrief(item.brief),
    feedbackItems: item.feedbackItems.map(cardFeedbackItem),
  };
}
