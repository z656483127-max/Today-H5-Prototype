import { layoutProfile } from '../readModels/layoutProfile.js';
// 调度内核（AGENT-ROLES §6.3）：布局建议的模型路径是 content.insight 作业（即时车道；不过闸/超时 → 规则口径，空建议）
import { runJob } from '../kernel/scheduler.js';
export { layoutProfile };
export { LAYOUT_MODEL, LAYOUT_RULE_NOTE, LAYOUT_MODEL_NOTE, layoutWithModel } from '../readModels/layoutProfile.js';

export async function layoutForFeedItems(feedItems, { actor = '*' } = {}) {
  if (process.env.DYNAMIC_LAYOUT_MODEL !== '1') return { modelSuggestions: [], modelMode: 'rule' };
  const usageText = feedItems.map((item) => item.title || '').join('\n').slice(0, 4000);
  const profile = await runJob('content.insight', { actor, trigger: 'layout', timeoutMs: 90e3 }, (signal) => layoutProfile({ usageText, signal }));
  if (!profile || !Array.isArray(profile.suggestions)) return { modelSuggestions: [], modelMode: 'rule-fallback' };
  return {
    modelSuggestions: profile.suggestions,
    modelMode: profile.mode,
  };
}
