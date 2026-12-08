import { layoutForFeedItems } from './layoutProfile.js';
import { readBriefContext, recurringTopics } from '../readModels/briefContext.js';
import { tomorrowRowOf } from '../modeContrast.js';
import { renderLadder, renderLayout, layoutRows } from '../presentation/briefViews.js';

function briefRows(actor) {
  const context = readBriefContext(actor);
  const { tasks, prefs, fb, scene } = context;
  const rows = tasks.map(task => ({ task, row: tomorrowRowOf({ task, actor, prefs, fb, scene }) }));
  return { rows, tasks, scene, capacity: context.capacity, cap: context.cap };
}

export function getBriefLadder(actor) {
  return renderLadder(briefRows(actor));
}

export async function getLayout(actor) {
  const context = briefRows(actor);
  const feedItems = layoutRows(context);
  const insightItems = recurringTopics(context.tasks);
  // 模型路径：DYNAMIC_LAYOUT_MODEL=1 时推断（附加 modelSuggestions，不动规则版恒定缺省）
  const { modelSuggestions, modelMode } = await layoutForFeedItems(feedItems, { actor });
  return renderLayout({ feedItems, insightItems, scene: context.scene, capacity: context.capacity, modelSuggestions, modelMode });
}
