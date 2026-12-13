import { relationCostOf, relationCostNodes } from '../application/relationCost.js';
import { createRelationStore } from '../relationGraph.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { candidatePipelineEnabled, readRoutedTasks } from '../candidatePipeline.js';
import { defaultFeedbackStore } from '../feedback.js';
import { createSceneStore, SCENES } from '../sceneContext.js';
import { createSuppressionStore } from '../suppression.js';
import { createTimingFeedbackStore } from '../timingFeedbackStore.js';
import { timingProfileOf, activityOf } from '../timingProfile.js';
import { createMessageStore } from '../messageStore.js';
import { businessTimeZone } from '../businessDay.js';
import { interruptBudget } from '../interruptBudget.js';
import { appliedBudgetFor } from '../thresholds.js';
import { getOwnerFlags } from '../ownerFlags.js';
import { defaultTckBundleStore } from '../../tck/feature.mjs';

// 统一打扰预算（cc 2026-12-10）：四路「嫌打扰」信号 → 档位（推送上限 / 每批卡张数）。读失败的那路按 0 算（只会更宽松地回到原口径）。
// G1（2026-12-11）：TOMORROW_THRESHOLD_APPLY=1 且有 applied 调阈快照时，用快照里的 pushCap/cardsPerBatch 覆盖；
// 调阈回路自己算快照时传 apply:false，避免「用旧快照算新快照」自锁。
export function interruptBudgetFor(actor, { now = Date.now(), interruptedToday = 0, apply = true } = {}) {
  // 他点过「恢复正常」：之前的信号不算（之后再嫌会重新降档）
  let resetAt = NaN; try { resetAt = Date.parse(getOwnerFlags(actor).interruptResetAt); } catch { resetAt = NaN; }
  const since = Math.max(now - 30 * 86400e3, Number.isFinite(resetAt) ? resetAt : 0);
  if (Number.isFinite(resetAt) && now - resetAt < 86400e3) interruptedToday = 0;
  let intrusiveVotes = 0, cardShown = 0, cardDismissed = 0, timingPoor = 0;
  try {
    for (const f of defaultFeedbackStore().listFeedback({ actor }) || []) {
      if (f.kind === 'rating' && f.rating === 'down' && Array.isArray(f.reasons) && f.reasons.includes('too_intrusive') && Date.parse(f.createdAt) >= since) intrusiveVotes++;
    }
  } catch { /* 少一路信号 */ }
  try { const s = defaultTckBundleStore().seenStats({ ownerId: actor, days: Math.max(0, Math.min(14, (now - since) / 86400e3)) }); if (s.ok) { cardShown = s.shown; cardDismissed = s.dismissed; } } catch { /* 少一路信号 */ }
  // B3 决策（2026-12-13 DSH）：本路读失败按 0 算属「只会更宽松地回到原口径」的刻意降级，保留；
  // 用户可见的查询/导出已 fail-closed（timing/feedback GET 503、导出 503）。这里不改成显式失败以免打挂推送主链。
  try { timingPoor = createTimingFeedbackStore().list(actor).filter((x) => x.verdict === 'poor' && Date.parse(x.at) >= since).length; } catch { /* 少一路信号（已登记降级） */ }
  const base = interruptBudget({ intrusiveVotes, cardShown, cardDismissed, timingPoor, interruptedToday });
  const applied = apply ? appliedBudgetFor(actor, { now }) : null;
  if (!applied) return base;
  // 保留原信号（score/why）供复核；生效的只是两个数值阈值与档位名。
  return {
    ...base,
    level: applied.level,
    pushCap: applied.pushCap,
    cardsPerBatch: applied.cardsPerBatch,
    source: applied.source,
    snapshotId: applied.snapshotId,
    snapshotDay: applied.snapshotDay,
    base: { level: base.level, pushCap: base.pushCap, cardsPerBatch: base.cardsPerBatch },
  };
}

// 导出用（数据地图，cc 2026-12-10）：他设的全部屏蔽/「别再提」规则（含已撤销）
export function suppressionRulesFor(actor) {
  return createSuppressionStore().list(actor, { includeRevoked: true }).rules || [];
}

function activeRules(actor) {
  return createSuppressionStore().list(actor, { includeRevoked: false }).rules;
}

// 提醒时机反馈学到的口径（cc 12-09，Today wasTimingRight）：读失败只是没有这层口径，不拦推送
function timingOf(actor, now) {
  const zone = businessTimeZone();
  // 隐式口味：他自己发消息的时间（「这次聊天不记」的不算——userEpisodes 已排除）；读失败只是少这层，不拦推送
  let activity = null;
  try { activity = activityOf(createMessageStore().userEpisodes({ actor, limit: 2000 }).map((e) => e.ts), { now, zone }); } catch { activity = null; }
  try { return timingProfileOf(createTimingFeedbackStore().list(actor), { now, zone, activity }); } catch { return null; }
}

function ownerContext(actor, now, fbS, suppressionRules) {
  const selected = createSceneStore().get(actor).scene;
  return { ctx: { actor, now, fbS, suppressionRules, timing: timingOf(actor, now) }, scene: SCENES.includes(selected) ? selected : 'work' };
}

export function readPushContext(actor, now) {
  let rules;
  try { rules = activeRules(actor); } catch {
    return { ok: false, code: 'suppression.storage_error', message: '无法读取屏蔽规则，本轮停止推送' };
  }
  const fbS = defaultFeedbackStore().fresh();
  if (fbS.error) return { ok: false, code: 'feedback.storage_error', message: '无法读取反馈与任务状态，本轮停止推送' };
  return { ok: true, ...ownerContext(actor, now, fbS, rules) };
}

export function readPushTasks(query) {
  const { actor, now, taskId, limit, routedMode = candidatePipelineEnabled() } = query;
  const taskStore = storeForOwner(actor);
  if (routedMode) return readRoutedTasks({ actor, now, taskStore, taskId, limit });
  const tasks = Object.hasOwn(query, 'taskId') ? [taskStore.tasks.get(taskId)].filter(Boolean) : taskStore.tasks.list({ limit });
  return { ok: true, tasks };
}

// A correction requires a current, successfully executed task with an eligible route.
export function readOwnedBrakeInputs(actor, taskId, now) {
  const taskStore = storeForOwner(actor), task = taskStore.tasks.get(taskId);
  if (!task) return { ok: false, status: 404, code: 'brake.not_found', message: '任务不存在' };
  if (task.status !== 'succeeded') return { ok: false, status: 409, code: 'brake.execution_incomplete', message: '任务尚未成功完成，请先核对执行结果' };
  if (candidatePipelineEnabled()) {
    const routed = readRoutedTasks({ actor, taskStore, now, taskId, limit: 1 });
    if (!routed.ok) return { ...routed, status: 503 };
    if (!routed.tasks.length) return { ok: false, status: 409, code: 'brake.candidate_ineligible', message: '来源已过期或未通过准入，请先核实来源，不能强行投递' };
  }
  const fbS = defaultFeedbackStore().fresh();
  if (fbS.error) return { ok: false, status: 503, code: 'feedback.storage_error', message: '反馈不可读，未放行' };
  return { ok: true, task, ...ownerContext(actor, now, fbS, activeRules(actor)) };
}

export function readPushRelationCost(actor, task, scene) {
  const text = [task.name, task.result?.title, task.description].filter(Boolean).join(' ');
  let relations = [];
  try {
    const grouped = createRelationStore().grouped(actor).groups;
    relations = relationCostNodes(Object.values(grouped || {}).flat()).filter(node => node.name !== actor);
  } catch { /* Explicit task wording still works when the graph is unavailable. */ }
  return relationCostOf({text,scene,relations});
}
