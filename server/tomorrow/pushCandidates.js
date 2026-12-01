import { storeForOwner } from './authn/ownerStore.js';
import { CONTEXTS } from './contextDecision.js';
import { defaultFeedbackStore } from './feedback.js';
import { notificationHoldForTask } from './judge/decide.js';
import { createPushService, screenEntry } from './pushService.js';
import { SELECTION_STRATEGIES, selectByStrategy } from './proactiveScheduler.js';
import { createSceneStore } from './sceneContext.js';
import { createSuppressionStore } from './suppression.js';
import { candidatePipelineEnabled, readRoutedTasks } from './candidatePipeline.js';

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
  const routedMode = candidatePipelineEnabled();
  const routed = routedMode ? readRoutedTasks({ actor, taskStore: storeForOwner(actor), now,
    limit: ranked ? Number.MAX_SAFE_INTEGER : 100 }) : null;
  if (routed && !routed.ok) return routed;
  const tasks = routedMode ? routed.tasks : storeForOwner(actor).tasks.list({ limit: ranked ? Number.MAX_SAFE_INTEGER : 100 });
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

// An accepted batch is not permission to send later: every dispatch rereads its route
// and current user constraints. No fallback to an un-routed task is allowed here.
export function recheckRoutedPushCandidate({ actor, taskId, now = Date.now() }) {
  try {
    const routed = readRoutedTasks({ actor, taskStore: storeForOwner(actor), now, taskId, limit: 1 });
    if (!routed.ok) return routed;
    const task = routed.tasks.find((item) => item.id === taskId && item.taskType === 'plan' && item.result);
    if (!task) return { ok: true, hold: true, code: 'candidate_ineligible', reason: '候选已失效、被拒绝或不属于当前账号，本次不发送' };
    let suppressionRules;
    try { suppressionRules = createSuppressionStore().list(actor, { includeRevoked: false }).rules; }
    catch { return { ok: false, code: 'suppression.storage_error', message: '无法读取屏蔽规则，本轮停止推送' }; }
    const fbS = defaultFeedbackStore().fresh();
    if (fbS.error) return { ok: false, code: 'feedback.storage_error', message: '无法读取反馈与任务状态，本轮停止推送' };
    const currentScene = createSceneStore().get(actor).scene;
    const scene = CONTEXTS.includes(currentScene) ? currentScene : 'work';
    const gate = notificationHoldForTask(task, { actor, now, fbS, suppressionRules }) ||
      screenEntry({ entry: { taskId }, scene, hour: new Date(now).getHours(), now });
    return { ok: true, ...gate };
  } catch {
    return { ok: false, code: 'candidate_queue.storage_error', message: '无法复验推送候选，本轮停止发送' };
  }
}
