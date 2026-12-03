import { openPushReview, recheckPushCandidate } from './brakePolicy.js';
import { createPushService } from './pushService.js';
import { SELECTION_STRATEGIES, selectByStrategy } from './proactiveScheduler.js';

export { recheckPushCandidate };

// 手动和守护共用同一候选入口。读取用户约束失败时整批停发。
export function readPushCandidates({ actor, now = Date.now(), strategy = process.env.TOMORROW_PUSH_SELECTION_STRATEGY, maxWaitMs,
  pushService = createPushService(), deliveryState = pushService.deliverySnapshot(actor) }) {
  if (!deliveryState.ok) return deliveryState;
  const ranked = SELECTION_STRATEGIES.includes(strategy) && strategy !== 'none';
  // A recent-first LIMIT would exclude the very tasks aging is meant to surface.
  const batch = openPushReview(actor, now, ranked ? Number.MAX_SAFE_INTEGER : 100);
  if (!batch.ok) return batch;
  const candidates = [];
  const held = [];
  const deduped = [];
  for (const task of batch.tasks) {
    if (task?.taskType !== 'plan' || !task.result) continue;
    const entry = { taskId: task.id };
    if (task.disposition === 'done') {
      held.push({ taskId: task.id, hold: true, code: 'task_done',
        reason: '你已完成这条任务，停止提醒；恢复任务后重新判断', canOverride: false });
      continue;
    }
    let gate;
    try { gate = batch.review(task); }
    catch { return { ok: false, code: 'brake.storage_error', message: '无法读取协商记录，本轮停止推送' }; }
    if (gate.hold) held.push({ ...gate, taskId: task.id });
    else if (ranked && deliveryState.sentKeys.has(pushService.dedupKeyOf({ actor, taskId: task.id, nowMs: now }))) deduped.push(task.id);
    else candidates.push({ entry, score: task.score ?? task.result.score, queuedAt: task.queuedAt ?? task.createdAt });
  }
  const entries = selectByStrategy(candidates, { strategy, now, maxWaitMs, limit: ranked ? 100 : candidates.length }).map(({ entry }) => entry);
  return { ok: true, entries, held, deduped };
}

// An accepted batch is not permission to send later: every dispatch rereads its route
// and current user constraints. No fallback to an un-routed task is allowed here.
export function recheckRoutedPushCandidate({ actor, taskId, now = Date.now() }) {
  return recheckPushCandidate({actor,taskId,now,routedMode:true});
}
