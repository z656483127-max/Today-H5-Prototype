import { storeForOwner } from './authn/ownerStore.js';
import { CONTEXTS } from './contextDecision.js';
import { defaultFeedbackStore } from './feedback.js';
import { notificationHoldForTask } from './judge/decide.js';
import { createPushService, screenEntry } from './pushService.js';
import { SELECTION_STRATEGIES, selectByStrategy } from './proactiveScheduler.js';
import { createSceneStore } from './sceneContext.js';
import { createSuppressionStore } from './suppression.js';

// 手动和守护共用同一候选入口。读取用户约束失败时整批停发。
export function readPushCandidates({ actor, now = Date.now(), strategy = process.env.TOMORROW_PUSH_SELECTION_STRATEGY, maxWaitMs,
  pushService = createPushService(), deliveryState = pushService.deliverySnapshot(actor) }) {
  if (!deliveryState.ok) return deliveryState;
  let suppressionRules;
  try {
    suppressionRules = createSuppressionStore().list(actor, { includeRevoked: false }).rules;
  } catch {
    return { ok: false, code: 'suppression.storage_error', message: '无法读取屏蔽规则，本轮停止推送' };
  }
  const fbS = defaultFeedbackStore().fresh();
  if (fbS.error) return { ok: false, code: 'feedback.storage_error', message: '无法读取反馈与任务状态，本轮停止推送' };

  const currentScene = createSceneStore().get(actor).scene;
  const scene = CONTEXTS.includes(currentScene) ? currentScene : 'work';
  const hour = new Date(now).getHours();
  const candidates = [];
  const held = [];
  const deduped = [];
  const ctx = { actor, now, fbS, suppressionRules };
  const ranked = SELECTION_STRATEGIES.includes(strategy) && strategy !== 'none';
  // A recent-first LIMIT would exclude the very tasks aging is meant to surface.
  const tasks = storeForOwner(actor).tasks.list({ limit: ranked ? Number.MAX_SAFE_INTEGER : 100 });
  for (const task of tasks) {
    if (task?.taskType !== 'plan' || !task.result) continue;
    const entry = { taskId: task.id };
    const gate = notificationHoldForTask(task, ctx) || screenEntry({ entry, scene, hour, now });
    if (gate.hold) held.push({ taskId: task.id, hold: true, code: gate.code, reason: gate.reason });
    else if (ranked && deliveryState.sentKeys.has(pushService.dedupKeyOf({ actor, taskId: task.id, nowMs: now }))) deduped.push(task.id);
    else candidates.push({ entry, score: task.score ?? task.result.score, queuedAt: task.queuedAt ?? task.createdAt });
  }
  const entries = selectByStrategy(candidates, { strategy, now, maxWaitMs, limit: ranked ? 100 : candidates.length }).map(({ entry }) => entry);
  return { ok: true, entries, held, deduped };
}
