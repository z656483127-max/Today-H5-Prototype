import { CARD_FEEDBACK_REASONS } from '../cardFeedbackReasons.js';
import { presentTask } from './feed.js';

const SUBSCRIPTION_NOTE = '订阅匹配以事件流为准，feed 卡片未逐条标注时为空';
const SUBSCRIPTION_DISPATCH = {
  'judge.feed': '该卡片进入今日页',
  'relation.recent': '关系近况已更新',
  'state.counters': '全局计数+1',
  'memory.index': '可入记忆索引',
  'insight.candidates': '纳入照见候选扫描',
};

export function feedResponse({ items, recipe, recipeStatus, brakes, guards, judgment, suppressions, matchedSubscriptions, dayStateApplied }) {
  return {
    object: 'feed', recipe, recipeStatus, brakes, cardFeedbackReasons: CARD_FEEDBACK_REASONS,
    items: items.map(presentTask), guards, judgment,
    mode: 'rule', modeLabel: '规则版判断（judge4 v1 · 标签为规则拟合）',
    suppressions, matchedSubscriptions, dayStateApplied,
    ...(matchedSubscriptions.length ? {
      subscriptionDispatch: Object.fromEntries(matchedSubscriptions
        .filter(id => SUBSCRIPTION_DISPATCH[id]).map(id => [id, SUBSCRIPTION_DISPATCH[id]])),
    } : { note: SUBSCRIPTION_NOTE }),
  };
}
