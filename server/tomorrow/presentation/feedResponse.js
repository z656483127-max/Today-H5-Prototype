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

export function feedResponse({ items, recipe, recipeStatus, brakes, guards, judgment, suppressions, matchedSubscriptions, dayStateApplied,
  infoCandidates, infoCandidateCounts, infoCandidateBySource, relay, admission }) {
  return {
    object: 'feed', recipe, recipeStatus, brakes, cardFeedbackReasons: CARD_FEEDBACK_REASONS,
    items: items.map(presentTask), guards, judgment,
    // G3 链路② P1-3（开关 TOMORROW_RELAY_V2）：中继层计数与 admission 标注（关时不出现）。
    ...(relay && typeof relay === 'object' ? { relay } : {}),
    ...(admission && typeof admission === 'object' ? { admission } : {}),
    // P0-2：非任务候选面（记忆/关系/日历/情绪）的「该不该给」判定结果。
    // additive 字段：不混入 items/recipe，任务卡契约不变；无候选时整组字段不出现。
    ...(Array.isArray(infoCandidates) && infoCandidates.length
      ? { infoCandidates, infoCandidateCounts, infoCandidateBySource }
      : {}),
    mode: 'rule', modeLabel: '规则版判断（judge4 v1 · 标签为规则拟合）',
    suppressions, matchedSubscriptions, dayStateApplied,
    ...(matchedSubscriptions.length ? {
      subscriptionDispatch: Object.fromEntries(matchedSubscriptions
        .filter(id => SUBSCRIPTION_DISPATCH[id]).map(id => [id, SUBSCRIPTION_DISPATCH[id]])),
    } : { note: SUBSCRIPTION_NOTE }),
  };
}
