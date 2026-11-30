// 推送守护（最小版）：定时 tick → 队列 → 拦截（屏蔽链/时机/每日上限）→ 幂等 → 推送 → 计数
// 依据：分工 DSH 自动推送；施工任务书期三 G7/G8 消费者。
// 现状边界（如实标注）：
//   G8 deliveredToday：本模块拦截 + 计数（每日上限 5 条）✅
//   G8 readToday：read 端点 + sw notificationclick 回写 ✅
//   G7 interrupted：只有读（打扰感计数），写入口与「打扰感高降频」拦截待语音打断/拒收接线（TODO）
// 不装依赖、不开进程内定时器：调度由 custom server（demo-acceptance/server.js）每 5 分钟 HTTP tick。
import fs from 'node:fs';
import { createPushService, screenEntry, pushStorePath } from './pushService.js';
import { nowPushEntries } from './proactiveScheduler.js';
import { defaultFeedbackStore } from './feedback.js';
import { createSuppressionStore } from './suppression.js';
import { createSceneStore } from './sceneContext.js';
import { topicKey, topicTextOfTask } from './feedbackShadow.js';
import { store } from '../store/index.js';
import { readDayState, bumpDayState } from './events/state.js';
import { CONTEXTS } from './contextDecision.js';

const DAILY_CAP = 5; // G8：每天最多推 5 条
const INTERRUPT_LIMIT = 2; // G7：今天被打扰 ≥2 次 → 本轮暂停推送（打扰感语义：当天不再打扰）
const MIN_INTERVAL_MS = 90 * 60 * 1000; // M09：推送间隔下限 90 分钟（4次/6h 舒适上限的最小实现）

// 所有订阅过的 actor（从 push store JSON 读，多用户各跑各的）
export function listActors(env = process.env) {
  try {
    const s = JSON.parse(fs.readFileSync(pushStorePath(env), 'utf8'));
    return [...new Set((Array.isArray(s.subs) ? s.subs : []).map((x) => x && x.actor).filter(Boolean))];
  } catch (_) {
    return [];
  }
}

// M09 推送间隔下限（纯函数）：lastPushAt 为空/非法 → 放行；now-lastPushAt < minIntervalMs → 挡 + 剩余等待
export function intervalThrottle({ lastPushAt, now = Date.now(), minIntervalMs = MIN_INTERVAL_MS } = {}) {
  const at = lastPushAt ? new Date(lastPushAt).getTime() : NaN;
  if (!Number.isFinite(at)) return { blocked: false, waitMs: 0 };
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const elapsed = nowMs - at;
  if (elapsed < minIntervalMs) {
    return { blocked: true, waitMs: Math.min(minIntervalMs, Math.max(0, minIntervalMs - elapsed)) };
  }
  return { blocked: false, waitMs: 0 };
}

// 单个 actor 的一轮守护 tick（幂等：dedupKey 按 actor+taskId+天）
export async function guardianTick({ actor, env = process.env, nowMs = Date.now() } = {}) {
  if (!actor) return { ok: false, error: 'actor required' };
  const pushService = createPushService({ env });
  const vapid = pushService.ensureConfigured();
  if (!vapid.ok) return { ok: false, code: vapid.code, message: vapid.message };
  if (!pushService.listByActor(actor).length) return { ok: true, skipped: 'no_subscriptions' };

  // G8 每日上限（打断防轰炸）
  const ds = readDayState({ actor, fields: ['deliveredToday', 'interrupted'] });
  const vals = ds.ok ? ds.values : {};
  const delivered = Number((vals.deliveredToday && vals.deliveredToday.count) || 0);
  if (delivered >= DAILY_CAP) return { ok: true, skipped: 'daily_cap', note: '今天已推满 ' + DAILY_CAP + ' 条' };
  const interrupted = Number((vals.interrupted && vals.interrupted.count) || 0);
  // G7 打扰感拦截：今天被打断 ≥2 次 → 本轮暂停（不区分急事——dueAt 未进 entry，急事判据留给批次 4）
  if (interrupted >= INTERRUPT_LIMIT) {
    return { ok: true, skipped: 'interrupted_high', note: '今天被打断 ' + interrupted + ' 次，本轮暂停推送' };
  }

  // M09 推送间隔下限：距上次推送不足 90 分钟 → 本轮跳过（在 G8/G7 之后）
  const lastPushAt = (vals.deliveredToday && vals.deliveredToday.at) || null;
  const itv = intervalThrottle({ lastPushAt, now: nowMs });
  if (itv.blocked) {
    return { ok: true, skipped: 'interval_throttle', note: '距上次推送不足 90 分钟（约 ' + Math.ceil(itv.waitMs / 60000) + ' 分钟后）' };
  }

  // 与手动触发同口径：场景 + 屏蔽链 + 队列
  const sceneVal = createSceneStore().get(actor).scene;
  const scene = CONTEXTS.includes(sceneVal) ? sceneVal : 'work';
  let rules = [];
  try { rules = createSuppressionStore().list(actor, { includeRevoked: false }).rules; } catch (_) { rules = []; }
  const fbS = defaultFeedbackStore().fresh();
  const tasks = store.tasks.list({ limit: 100 }).filter((t) => t && t.taskType === 'plan' && t.result);
  const snapInput = tasks.map((t) => {
    const tsRec = fbS.getTaskState({ taskId: t.id, actor }) || { state: 'pending' };
    return { id: t.id, state: tsRec.state, deferredUntil: tsRec.deferredUntil || null, topicKey: topicKey(topicTextOfTask(t)) };
  });
  const snap = nowPushEntries({ tasks: snapInput, suppressions: [] });
  const hour = new Date(nowMs).getHours();
  const sent = [];
  const skipped = [];
  let removed = 0;
  for (const entry of snap.entries) {
    const screened = screenEntry({ entry, rules, scene, hour, now: nowMs });
    if (screened.blocked) { skipped.push({ taskId: entry.taskId, reason: screened.reason }); continue; }
    const dedupKey = pushService.dedupKeyOf({ actor, taskId: entry.taskId, nowMs });
    if (pushService.hasSent(dedupKey)) { skipped.push({ taskId: entry.taskId, reason: 'dedup' }); continue; }
    const r = await pushService.deliver({
      actor,
      payload: { title: 'Tomorrow 提醒', body: '有一件事现在该推给你：' + entry.taskId },
      target: '/tomorrow-muse.html?tab=tasks&taskId=' + encodeURIComponent(entry.taskId),
      dedupKey,
      vapid: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    });
    removed += r.removed;
    if (r.sent > 0) sent.push({ taskId: entry.taskId, subscriptions: r.sent });
    else skipped.push({ taskId: entry.taskId, reason: r.reason || 'fail' });
  }
  // 推后计数（G8）
  if (sent.length) {
    bumpDayState({ actor, field: 'deliveredToday', value: { count: delivered + sent.length, at: new Date(nowMs).toISOString() } });
  }
  return { ok: true, sent, skipped, removedSubscriptions: removed, dayState: { deliveredToday: delivered + sent.length, interrupted } };
}

// 已读回写（G8 readToday）：notificationclick 由 sw 调，按 endpoint 反查 actor
export function markRead({ endpoint, env = process.env, nowMs = Date.now() } = {}) {
  if (!endpoint) return { ok: false, error: 'endpoint required' };
  const actor = listActors(env).find((a) => createPushService({ env }).listByActor(a).some((s) => s.endpoint === endpoint));
  if (!actor) return { ok: false, error: 'endpoint not subscribed' };
  const ds = readDayState({ actor, fields: ['readToday'] });
  const cur = Number((ds.ok && ds.values.readToday && ds.values.readToday.count) || 0);
  bumpDayState({ actor, field: 'readToday', value: { count: cur + 1, at: new Date(nowMs).toISOString() } });
  return { ok: true, actor, readToday: cur + 1 };
}

// G7 打扰感写入口：打断 AI 说话（前端）/ 滑掉通知（sw）→ interrupted+1
export function markInterrupted({ actor, endpoint, env = process.env, nowMs = Date.now() } = {}) {
  let target = actor;
  if (!target && endpoint) {
    target = listActors(env).find((a) => createPushService({ env }).listByActor(a).some((s) => s.endpoint === endpoint));
  }
  if (!target) return { ok: false, error: 'actor or subscribed endpoint required' };
  const ds = readDayState({ actor: target, fields: ['interrupted'] });
  const cur = Number((ds.ok && ds.values.interrupted && ds.values.interrupted.count) || 0);
  bumpDayState({ actor: target, field: 'interrupted', value: { count: cur + 1, at: new Date(nowMs).toISOString() } });
  return { ok: true, actor: target, interrupted: cur + 1 };
}
