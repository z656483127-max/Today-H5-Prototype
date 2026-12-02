import { readFeedInputs, readJudgedFeed } from '../readModels/feed.js';
import { createBrakeStore } from '../brake.js';
import { reviewNotificationBrake } from '../brakePolicy.js';
import { matchSubscriptions } from '../events/subscriptions.js';
import { feedToDeliveryState } from '../deliveryStates.js';
import { rewriteRecipe } from '../recipeRewrite.js';
import { feedResponse } from '../presentation/feedResponse.js';

function matchFeedSubscriptions(items) {
  const ids = new Set();
  for (const card of items) {
    let channel;
    if (card.executionStatus !== undefined || (card.judgment && typeof card.judgment === 'object')) channel = 'plan';
    else if (card.feedbackId || card.feedbackKind || card.kind === 'feedback') channel = 'feedback';
    if (!channel) continue;
    for (const id of matchSubscriptions({ channel, depth: 'mid', tags: {} })) ids.add(id);
  }
  return [...ids];
}

function prepareDelivery(items, actor, scene, now) {
  const eligible = items.filter(item => ['give_now', 'give_brief'].includes(item.decision) && !item.suppressed);
  const result = rewriteRecipe({ actor, scene, now, candidates: eligible.map(item => ({ id: item.id, fact: item.brief.conclusion })) });
  const forms = new Map(eligible.map(item => [item.id, item.judgment.form]));
  const recipe = result.ok ? { ...result.recipe, slots: result.recipe.slots.map(slot =>
    forms.get(slot.candidateId) === 'one' ? { ...slot, form: 'one' } : slot) } : null;
  const slots = new Map((recipe?.slots || []).map(slot => [slot.candidateId, slot.form]));
  return {
    recipe, recipeStatus: { ok: result.ok, ...(result.code ? { code: result.code, message: result.message } : {}) },
    items: items.map(item => ({
      ...item,
      ...(slots.has(item.id) ? { presentationForm: slots.get(item.id) } : {}),
      deliveryState: feedToDeliveryState({ verdict: item.decision, suppressed: item.suppressed }),
    })),
  };
}

export function readTodayFeed(actor, stateHeader) {
  const input = readFeedInputs(actor, stateHeader);
  if (!input.ok) return { status: 503, body: input.body };
  const { tasks, fbSnapshot, suppressionRules, scene } = input;
  const brakeReviews = new Map();
  const brakeNow = Date.now();
  const store = createBrakeStore({ now: () => brakeNow });
  try {
    for (const task of tasks) {
      const gate = reviewNotificationBrake(task, { actor, now: brakeNow, fbS: fbSnapshot, suppressionRules },
        { scene: scene || 'work', store });
      brakeReviews.set(task.id, gate);
    }
  } catch {
    return { status: 503, body: { ok: false, code: 'brake.storage_error', message: '无法读取协商记录，请稍后重试' } };
  }
  const judged = readJudgedFeed(input, brakeReviews);
  const delivery = prepareDelivery(judged.items, actor, scene, brakeNow);
  const body = feedResponse({ ...judged, ...delivery, matchedSubscriptions: matchFeedSubscriptions(judged.items),
    brakes: [...brakeReviews.values()].filter(gate => gate?.hold || gate?.overridden) });
  return { status: 200, body };
}
