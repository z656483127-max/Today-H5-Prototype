import { layoutProfile } from '../readModels/layoutProfile.js';
export { layoutProfile };
export { LAYOUT_MODEL, LAYOUT_RULE_NOTE, LAYOUT_MODEL_NOTE, layoutWithModel } from '../readModels/layoutProfile.js';

export async function layoutForFeedItems(feedItems) {
  if (process.env.DYNAMIC_LAYOUT_MODEL !== '1') return { modelSuggestions: [], modelMode: 'rule' };
  const usageText = feedItems.map((item) => item.title || '').join('\n').slice(0, 4000);
  const profile = await layoutProfile({ usageText });
  return {
    modelSuggestions: profile.suggestions,
    modelMode: profile.mode,
  };
}
