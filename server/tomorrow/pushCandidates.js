import { storeForOwner } from './authn/ownerStore.js';
import { CONTEXTS } from './contextDecision.js';
import { defaultFeedbackStore } from './feedback.js';
import { notificationHoldForTask } from './judge/decide.js';
import { screenEntry } from './pushService.js';
import { createSceneStore } from './sceneContext.js';
import { createSuppressionStore } from './suppression.js';

// 手动和守护共用同一候选入口。读取用户约束失败时整批停发。
export function readPushCandidates({ actor, now = Date.now() }) {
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
  const entries = [];
  const held = [];
  const ctx = { actor, now, fbS, suppressionRules };
  for (const task of storeForOwner(actor).tasks.list({ limit: 100 })) {
    if (task?.taskType !== 'plan' || !task.result) continue;
    const entry = { taskId: task.id };
    const gate = notificationHoldForTask(task, ctx) || screenEntry({ entry, scene, hour, now });
    if (gate.hold) held.push({ taskId: task.id, hold: true, code: gate.code, reason: gate.reason });
    else entries.push(entry);
  }
  return { ok: true, entries, held };
}
