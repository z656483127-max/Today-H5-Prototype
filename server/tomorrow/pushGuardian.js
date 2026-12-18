import { evaluateCondition } from './conditionEngine.js';
import { judgeSpeakForSend } from './brakePolicy.js';
// 推送守护（最小版）：定时 tick → 队列 → 拦截（屏蔽链/时机/每日上限）→ 幂等 → 推送 → 计数
// 依据：分工 DSH 自动推送；施工任务书期三 G7/G8 消费者。
// 现状边界（如实标注）：
//   G8 deliveredToday：本模块拦截 + 计数（每日上限 5 条）✅
//   G8 readToday：read 端点 + sw notificationclick 回写 ✅
//   G7 interrupted：只有读（打扰感计数），写入口与「打扰感高降频」拦截待语音打断/拒收接线（TODO 2026-12-11, owner: 推送线——需语音打断/拒收接线）
//   P1 推送到期判据：dueAt 到期窗口任务进候选（duePushTargets，与 proactiveSpeak TRIGGER_DUE 同一窗口口径），
//     到期候选优先；delivery_unconfirmed 预占由 pushService 超时释放（30 分钟/当日重试一次）。
//   P1-b 刚点过「延后」不推：任务页「延后」写 disposition='deferred'，taskSalience 在 1 小时内判 phase='snoozed'
//     （SALIENCE.SNOOZE_MS，与任务页文案「1 小时后」一致）；duePushTargets 与 guardianTick 发送前复验都排除，
//     1 小时窗口过后自动重新进候选。没有独立的 snooze/snoozedUntil 字段，唯一口径就是 taskSalience 的 phase。
//   P1 同轮统一时钟：tick 内复验/判定/预占时龄一律用 nowMs，不混读墙钟。
//   M1 观察期（2026-12-07）：PUSH_JUDGE_DRYRUN 默认开 → 候选逐条跑 L1 判断层 decideTask，
//     把「推/不推 + reasonCode」写 C:\todaycap\push-dryrun\<本地日期>.jsonl，但不 claim 不投递；
//     显式 PUSH_JUDGE_DRYRUN=0 才走原有真推路径。观察期数据用于算与 Today 9 态一致率（M2）。
// 不装依赖、不开进程内定时器：调度由 custom server（demo-acceptance/server.js）每 5 分钟 HTTP tick。
import fs from 'node:fs';
import { withAuthDatabase } from './authn/store.js';
import { createPushService, pushStorePath, taskNotificationUrl } from './pushService.js';
import { readPushCandidates, recheckPushCandidate } from './pushCandidates.js';
import { storeForOwner } from './authn/ownerStore.js';
import { isOpenTask } from './taskOpen.js';
import { taskSalience } from './taskSalience.js';
import { localDayKey } from './events/identity.js';
import { claimGuardianDelivery, settleGuardianDelivery } from './guardianQuota.js';
import { readDayState, bumpDayState } from './events/state.js';
import { interruptBudgetFor } from './readModels/pushInputs.js';
import {
  appendPushDryRunRecord, buildPushDryRunRecord, buildPushDryRunTickRecord, buildPushJudgeContext,
  buildPushInfoDryRunRecord, judgeInfoPushCandidates, judgePushCandidate, pushDryRunLogPath,
  pushJudgeDryRunEnabled, readPushDryRunSeen,
} from './readModels/pushJudge.js';
import { recordJudgedItem, recordPushBatchOutcomes } from './application/deliveryRecording.js';

const DAILY_CAP = 5; // G8：每天最多推 5 条
const INTERRUPT_LIMIT = 2; // G7：今天被打扰 ≥2 次 → 本轮暂停推送（打扰感语义：当天不再打扰）
const MIN_INTERVAL_MS = 90 * 60 * 1000; // M09：推送间隔下限 90 分钟（4次/6h 舒适上限的最小实现）
// 用户自己要的到点提醒（dueAt 到期窗口）≠ 主动开口：不受 G8 上限 / G7 打扰感 / defer9 / M09 间隔这些
// 「防打扰」闸约束（cc 2026-12-06 链路审计：8:00、8:30 两条提醒，第二条被 90 分钟间隔压到窗口外 → 永久丢失）。
// 仍受：同意开关、订阅、屏蔽链/暂停（recheck hold）、已完成、同日去重；另设一个宽松的单日安全上限防异常刷屏。
const DUE_DAILY_CAP = 30;

// nightly 显式选项且启用认证时，以有效账号为复盘主体；推送默认口径不变。
// 旧演示模式保留订阅列表；guardianTick 仍独立检查推送同意和订阅。
export function listActors(env = process.env, { scope } = {}) {
  // Fail explicitly on account-store errors; never fall back to stale subscriptions.
  if (scope === 'nightly' && env.TOMORROW_AUTHN_ENABLED === '1') {
    return withAuthDatabase(env, db =>
      db.prepare("SELECT owner_id FROM accounts WHERE status = 'active' ORDER BY owner_id").all()
        .map(row => row.owner_id), { readOnly: true });
  }
  try {
    const s = JSON.parse(fs.readFileSync(pushStorePath(env), 'utf8'));
    return [...new Set((Array.isArray(s.subs) ? s.subs : []).map((x) => x && x.actor).filter(Boolean))];
  } catch (_) {
    return [];
  }
}

// The tick endpoint must distinguish an empty subscription store from a damaged one.
// Keep listActors()'s legacy/default and nightly contracts unchanged.
export function readPushTickActors(env = process.env) {
  const failure = () => ({ ok: false, code: 'push.storage_error', message: '无法读取推送订阅，本轮停止' });
  let state;
  try { state = JSON.parse(fs.readFileSync(pushStorePath(env), 'utf8')); }
  catch (error) {
    return error?.code === 'ENOENT' ? { ok: true, actors: [] } : failure();
  }
  if (!Array.isArray(state?.subs) || state.subs.some(row =>
    typeof row?.actor !== 'string' || !row.actor.trim())) return failure();
  // Reuse the push store's version/consent/reservation validation, without writing.
  if (!createPushService({ env }).deliverySnapshot('').ok) return failure();
  return { ok: true, actors: [...new Set(state.subs.map(row => row.actor))] };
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

// O21 简报时间偏好（defer9，纯函数）：偏好文本同时含「9 点」（左边界防「19 点」误命中）与「明天/明早」
// → 9 点前不推；9 点后当天正常推。
// 语义修正（代码审核 HIGH）：原实现返回「下一个 9 点」（9 点后=明天），配合 guardianTick 的 now<next9 判断
// 会导致 9 点后全天被拦（5 分钟 tick 只有恰好 09:00:00.000 放行）=偏好打开即永不推送。
// 正确语义：「明天的事明天 9 点再推」= 9 点前别打扰，9 点后正常。
export function defer9Check({ now = new Date(), prefs = [] } = {}) {
  const d = now instanceof Date ? now : new Date(now);
  const nowMs = Number.isFinite(d.getTime()) ? d.getTime() : Date.now();
  const textOf = (p) => (p && typeof p === 'object' ? String(p.text || '') : String(p || ''));
  const hasDefer9 = (Array.isArray(prefs) ? prefs : []).some((p) => /(^|[^0-9])9\s*点/.test(textOf(p)) && /明天|明早/.test(textOf(p)));
  if (!hasDefer9) return { deferUntilNext9: false };
  const today9 = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0, 0, 0).getTime();
  // 今天 9 点前 → 延后到 9 点；9 点后 → 放行（当天正常推）
  return { deferUntilNext9: evaluateCondition({ actor: 'scheduler', condition: 'push.before-nine', now: nowMs }).satisfied, next9Ms: today9 };
}

// P1-b 刚点过「延后」的 1 小时内不推（DSH 任务①，2026-12-06）：任务页「延后」= disposition 'deferred'，
// taskSalience 从最后一次改动（updatedAt，store 每次处置写入都会刷新）起算 1 小时内判 phase='snoozed'。
// 这里不复制一套时间判断，直接复用同一口径（taskSalience）；disposition 前置短路只是省掉全量任务的文本分类。
// 没有独立 snooze/snoozedUntil/snoozeAt 字段：phase==='snoozed' 是派生态，来源见 taskSalience.js SNOOZE_MS。
export function isSnoozedTask(task, now = Date.now()) {
  if (!task || typeof task !== 'object' || task.disposition !== 'deferred') return false;
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  return taskSalience(task, { now: nowMs }).phase === 'snoozed';
}

// P1 推送到期判据：dueAt 到期窗口（now ∈ [dueAt, dueAt+60min]，与 conditionEngine 'proactive.due'、
// proactiveSpeak TRIGGER_DUE 同一口径）内的任务进候选。recent-first 候选读取（openPushReview 上限 100）
// 会漏掉窗口内老任务，本判据补上。只读任务域，读失败 fail-closed 返回空（不阻 tick；候选读取失败
// 有既有 storage_error 路径兜底）。一律按入参 now 判定，不读墙钟。
const DUE_SCAN_LIMIT = 100000;

export function duePushTargets({ actor, now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return [];
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const rows = [];
  try {
    const tasks = storeForOwner(actor).tasks.list({ limit: DUE_SCAN_LIMIT });
    if (!Array.isArray(tasks)) return [];
    for (const task of tasks) {
      if (!task || typeof task !== 'object' || typeof task.id !== 'string' || !task.id.trim()) continue;
      // ④「办完没有」统一用 isOpenTask（未办完=开放任务）：已完成/已取消/已归档/后台作业跑完都不再推
      if (!isOpenTask(task)) continue;
      // 刚点过「延后」的 1 小时内不推（phase==='snoozed'）：点了延后，到点也不该催
      if (isSnoozedTask(task, nowMs)) continue;
      const dueAt = Number(task.dueAt);
      if (!Number.isFinite(dueAt)) continue;
      if (evaluateCondition({ actor: 'scheduler', condition: 'proactive.due', ctx: { dueAt }, now: nowMs }).satisfied) {
        rows.push({ taskId: task.id, dueAt, task });
      }
    }
  } catch {
    return [];
  }
  rows.sort((a, b) => a.dueAt - b.dueAt || (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0));
  return rows;
}

export function notificationBody(task, dueEntry) {
  const name = String((task && (task.name || task.title)) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) return dueEntry ? '你设的提醒到点了' : '有件事想跟你说一下';
  return dueEntry ? '到点了：' + name : '想提醒你一下：' + name;
}

// M1 观察期（影子模式）：把「原推送路径此刻会不会发」与「L1 判断层怎么判」都记进影子日志，但**不发送**。
//   · pipeline.wouldAttempt：只读复演真实循环的发送前闸（复验 hold / 同日去重 / 已闭合 / 延后 1h），
//     不 claimGuardianDelivery、不 deliver、不写 deliveredToday —— 观察期不能有投递副作用；
//   · judge / pushState / reasonCode：judge/decide.decideTask 的裁决（推/不推按 Today 9 态口径归一）；
//   · 同一天同一 actor+taskId 只记一条：dry-run 不 claim 投递额度，不能靠投递账本去重，改为读当天日志去重；
//   · 日志写失败不阻塞 tick（汇总进 dryRunLog.writeErrors，由调用方/报表如实暴露）。
async function observePushTick({ actor, env, nowMs, delivered, interrupted, deliveryState, pushService, candidates, gated }) {
  const decisions = { push: 0, no_delivery: 0, deferred_dnd: 0, suppressed: 0, unknown: 0 };
  const seenRead = readPushDryRunSeen({ env, nowMs, actor });
  const seen = seenRead.ok ? seenRead.keys : new Set();
  const observed = [];
  const skipped = [...candidates.held, ...candidates.deduped.map((taskId) => ({ taskId, reason: 'dedup' }))];
  let logged = 0;
  let dedupedObservations = 0;
  let writeErrors = 0;
  let lastWriteError = null;

  const context = buildPushJudgeContext({ actor, now: nowMs, env });
  const judgeContextError = context.ok ? null : { code: context.code || 'push_judge.context_error', message: context.message || '判断上下文不可用' };

  for (const entry of candidates.entries) {
    const taskId = entry.taskId;
    let task = null;
    let taskReadError = false;
    try { task = storeForOwner(actor).tasks.get(taskId); } catch { taskReadError = true; }

    // 只读复演真推循环的发送前闸（顺序与下面真推路径一致，但不产生任何写入）。
    let blocked = null;
    if (taskReadError) blocked = { code: 'storage_error', reason: '无法核对任务最新处置' };
    else {
      const current = recheckPushCandidate({ actor, taskId, now: Date.now() });
      if (!current.ok) blocked = { code: current.code || 'storage_error', reason: current.message || '无法复验候选' };
      else if (current.hold) blocked = { code: current.code || 'hold', reason: current.reason || '' };
      else {
        const dedupKey = pushService.dedupKeyOf({ actor, taskId, nowMs });
        if (deliveryState.sentKeys.has(dedupKey)) blocked = { code: 'dedup', reason: '这个任务今天已经推送过' };
        else if (!task || !isOpenTask(task)) blocked = { code: task ? 'task_done' : 'candidate_ineligible', reason: task ? '这条任务已办完或已取消，停止提醒' : '任务已不在当前账号范围，本次不发送' };
        else if (isSnoozedTask(task, Date.now())) blocked = { code: 'user_deferred', reason: '刚点了延后（1 小时内不推），到点提醒也先压着' };
      }
    }
    const pipeline = { wouldAttempt: !blocked, blockedBy: blocked ? blocked.code : null, reason: blocked ? blocked.reason : null };

    const judge = context.ok
      ? judgePushCandidate({ ctx: context.ctx, task })
      : { ok: false, code: judgeContextError.code, message: judgeContextError.message };
    const judgeError = judge.ok ? null : { code: judge.code || 'push_judge.error', message: judge.message || '' };
    const record = buildPushDryRunRecord({
      actor, nowMs, taskId,
      taskName: task ? (task.name || task.title || '') : '',
      dueAt: task ? task.dueAt : null,
      dueEntry: entry.dueEntry === true,
      judge, judgeError, pipeline,
    });
    if (Object.hasOwn(decisions, record.pushState)) decisions[record.pushState] += 1;
    else decisions.unknown += 1;

    const seenKey = actor + '\u0000' + taskId;
    const duplicate = seen.has(seenKey);
    let appended = { ok: true, skipped: true };
    if (!duplicate) {
      appended = appendPushDryRunRecord({ env, nowMs, record });
      if (appended.ok) { seen.add(seenKey); logged += 1; }
      else { writeErrors += 1; lastWriteError = appended.error; }
    } else dedupedObservations += 1;
    observed.push({
      taskId, pushState: record.pushState, wouldPush: record.wouldPush, reasonCode: record.reasonCode,
      duplicate, logged: duplicate ? false : appended.ok === true,
      pipelineWouldAttempt: pipeline.wouldAttempt, pipelineBlockedBy: pipeline.blockedBy,
    });
    // G3 ②③：观测期「判推但本轮不发」= Today pending（待执行），并记一次延迟账（开关默认关）。
    try {
      recordJudgedItem({ actor, env, now: nowMs, source: 'push_dryrun', dryRun: true,
        item: { taskId, pushState: record.pushState, reasonCode: record.reasonCode, reason: record.reason,
          judgment: { importance: judge.ok ? judge.importance : null, code: judge.ok ? judge.code : null } } });
    } catch { /* 账本失败不阻塞观察 */ }
  }

  // P0-2：非任务候选（记忆/关系/日历/情绪）也进「该不该推」判断——观察期写入独立 kind，
  // 不改变真实投递路径（真实推送仍只走任务链；非任务推送需另立通道，本轮如实记录为未接线）。
  const infoObserved = [];
  const infoDecisions = { push: 0, no_delivery: 0, deferred_dnd: 0, suppressed: 0, unknown: 0 };
  let infoLogged = 0;
  let infoDeduped = 0;
  let infoWriteErrors = 0;
  try {
    const info = judgeInfoPushCandidates({ actor, ctx: context.ok ? context.ctx : null, now: nowMs });
    if (info.ok) {
      for (const item of info.items) {
        const record = buildPushInfoDryRunRecord({ actor, nowMs, candidate: item });
        if (Object.hasOwn(infoDecisions, record.pushState)) infoDecisions[record.pushState] += 1;
        else infoDecisions.unknown += 1;
        const seenKey = 'info\u0000' + actor + '\u0000' + record.candidateId;
        const duplicate = seen.has(seenKey);
        let appended = { ok: true, skipped: true };
        if (!duplicate) {
          appended = appendPushDryRunRecord({ env, nowMs, record });
          if (appended.ok) { seen.add(seenKey); infoLogged += 1; }
          else infoWriteErrors += 1;
        } else infoDeduped += 1;
        infoObserved.push({ candidateId: record.candidateId, source: record.source, pushState: record.pushState,
          wouldPush: record.wouldPush, reasonCode: record.reasonCode, duplicate,
          logged: duplicate ? false : appended.ok === true });
        // 非任务候选的九态/延迟账：与任务同口径（开关默认关）。
        try {
          recordJudgedItem({ actor, env, now: nowMs, source: 'push_info_dryrun', dryRun: true,
            item: { ...item, taskId: item.id } });
        } catch { /* 账本失败不阻塞观察 */ }
      }
    }
  } catch { /* 观察失败不影响任务观察与 tick 主链 */ }

  const logPath = pushDryRunLogPath({ env, nowMs });
  // 风险 d（cc/DSH T1 2026-12-07）：routed 模式下 pushGuardian 里 due=[]，到点判据整体旁路；
  // 观察期必须在 tick 汇总里显式标注覆盖口径，M2 才能把"没看到到点候选"与"判断层不给"分开。
  const routeMode = env.TOMORROW_CANDIDATE_PIPELINE_ENABLED === '1' ? 'routed' : 'legacy';
  const tickRecord = buildPushDryRunTickRecord({
    actor, nowMs,
    gate: gated ? (gated.skipped || null) : null,
    entries: candidates.entries.length,
    held: candidates.held.length,
    deduped: candidates.deduped.length,
    decisions, logged, dedupedObservations, writeErrors, logPath, judgeContextError, routeMode,
    info: {
      total: infoObserved.length, logged: infoLogged, deduped: infoDeduped,
      writeErrors: infoWriteErrors, decisions: infoDecisions,
    },
  });
  const tickAppend = appendPushDryRunRecord({ env, nowMs, record: tickRecord });
  const totalWriteErrors = writeErrors + infoWriteErrors + (tickAppend.ok ? 0 : 1);
  return {
    ok: true,
    dryRun: true,
    mode: 'judge_dryrun',
    sent: [],
    skipped,
    removedSubscriptions: 0,
    speak: { total: 0, allowed: 0, blocked: 0, baseline: 0, failClosed: 0, stats: null },
    deliveryStatus: 'dry_run',
    observed,
    decisions,
    // P0-2：非任务候选面的观察输出（与任务 observed 分开，便于报表与回归）。
    infoObserved,
    infoDecisions,
    dryRunLog: {
      path: tickAppend.path || logPath,
      logged,
      infoLogged,
      dedupedObserved: dedupedObservations,
      writeErrors: totalWriteErrors,
      seenCorrupt: seenRead.corrupt || 0,
      error: lastWriteError || (tickAppend.ok ? null : tickAppend.error),
    },
    dayState: { deliveredToday: delivered, interrupted },
    ...(gated ? { proactiveGated: gated.skipped } : {}),
  };
}

// G3 ②③：真推路径的九态 + 延迟记账。只记本轮真实发生的结果（发送成功/失败/未确认/被拦），
// 不把观测期口径混进来；开关默认关时两函数都不写库。
function recordRealTickOutcomes({ actor, env, nowMs, sent, skipped, judgedByTask }) {
  recordPushBatchOutcomes({ actor, env, now: nowMs, sent, skipped, judgedByTask, source: 'push_tick' });
}

// 单个 actor 的一轮守护 tick（幂等：dedupKey 按 actor+taskId+天）
export async function guardianTick({ actor, env = process.env, nowMs = Date.now(), llm = null } = {}) {
  if (!actor) return { ok: false, error: 'actor required' };
  // M1 观察期：默认开（只记录判断层决定，不 claim 不投递）；=0 关闭，走原真推路径。
  const judgeDryRun = pushJudgeDryRunEnabled(env);
  const pushService = createPushService({ env });
  const deliveryState = pushService.deliverySnapshot(actor);
  if (!deliveryState.ok) return { ok: false, code: 'storage_error', note: deliveryState.message };
  // task-126：pushNow 管判断结果/主动提醒，pushRemind 管到点提醒（日程/任务/例程）；任一开且总开关开就还能发对应类别。
  if (!deliveryState.consent.enabled || (!deliveryState.consent.pushNow && !deliveryState.consent.pushRemind)) return { ok: true, skipped: 'consent_blocked' };
  const vapid = pushService.ensureConfigured();
  if (!vapid.ok) return { ok: false, code: vapid.code, message: vapid.message };
  if (!deliveryState.subscriptions.length) return { ok: true, skipped: 'no_subscriptions' };

  // G8 每日上限（打断防轰炸）；红线审核 G：day_state 读失败按 0 会放行推送 → fail-closed。
  // 例外：表未建（no such table）= 空状态（测试/新库），按 0 继续；真损坏/读错才拦。
  const ds = readDayState({ actor, dayKey: localDayKey(nowMs), fields: ['deliveredToday', 'interrupted'] });
  let vals = {};
  if (ds && ds.ok) {
    vals = ds.values || {};
  } else if (!(ds && /no such table/i.test(String(ds.error || '')))) {
    return { ok: false, code: 'storage_error', note: '全局状态读失败，本轮不推（fail-closed）' };
  }
  const delivered = Number((vals.deliveredToday && vals.deliveredToday.count) || 0);
  // 到期判据总是计算：候选准入仍由候选管线/旧路径各自决定，但偏好分类（pushRemind）与「关 pushRemind 不推到期任务」始终生效。
  const pipelineEnabled = env.TOMORROW_CANDIDATE_PIPELINE_ENABLED === '1';
  const dueAll = duePushTargets({ actor, now: nowMs });
  const dueIdSet = new Set(dueAll.map((row) => row.taskId));
  // 关闭 pushRemind：到点任务不再推（站内通知仍保留；本函数不 claim/发送；pushDueReminders 同样按该偏好拦截）。
  const due = !pipelineEnabled && deliveryState.consent.pushRemind ? dueAll : [];
  const allowProactive = deliveryState.consent.pushNow === true;
  // 统一打扰预算（cc 2026-12-10）：他嫌打扰（回复「太打扰」/卡片常划掉/时机常不合适/今天常打断）→ 主动推送上限从 5 降到 3 或 1；
  // 到点提醒不受影响。TOMORROW_INTERRUPT_BUDGET=0 关 = 固定 5 条。
  const interruptedNow = Number((vals.interrupted && vals.interrupted.count) || 0);
  let dailyCap = DAILY_CAP;
  if (env.TOMORROW_INTERRUPT_BUDGET !== '0') { try { dailyCap = Math.min(DAILY_CAP, interruptBudgetFor(actor, { now: nowMs, interruptedToday: interruptedNow }).pushCap); } catch { dailyCap = DAILY_CAP; } }
  // 防打扰闸只拦主动开口：命中时若本轮没有到期提醒 → 原样返回（契约不变）；有 → 只发到期提醒
  let gated = null;
  if (delivered >= dailyCap) gated = { ok: true, skipped: 'daily_cap', note: '今天已推满 ' + dailyCap + ' 条' + (dailyCap < DAILY_CAP ? '（他嫌打扰，今天收着点）' : '') };
  const interrupted = Number((vals.interrupted && vals.interrupted.count) || 0);
  // G7 打扰感拦截：今天被打断 ≥2 次 → 本轮暂停主动开口（用户自己要的到点提醒豁免）
  if (!gated && interrupted >= INTERRUPT_LIMIT) {
    gated = { ok: true, skipped: 'interrupted_high', note: '今天被打断 ' + interrupted + ' 次，本轮暂停推送' };
  }
  if (gated && !due.length && !judgeDryRun) return gated;

  // O21 简报时间偏好（defer9）：读显式偏好 → 距下一个 9 点还早（现在 < next9Ms）→ 按住，9 点再推
  let prefs;
  try { prefs = storeForOwner(actor).explicitPrefs.listByOwner(actor); }
  catch { return { ok: false, code: 'storage_error', note: '无法读取推送时间偏好，本轮不推' }; }
  const d9 = defer9Check({ now: new Date(nowMs), prefs });
  if (!gated && d9.deferUntilNext9 && nowMs < d9.next9Ms) {
    gated = { ok: true, skipped: 'defer9', note: '简报时间偏好：9 点再推' };
    if (!due.length && !judgeDryRun) return gated;
  }

  // M09 推送间隔下限：距上次推送不足 90 分钟 → 本轮跳过（在 G8/G7 之后）
  const lastPushAt = (vals.deliveredToday && vals.deliveredToday.at) || null;
  const itv = intervalThrottle({ lastPushAt, now: nowMs });
  if (!gated && itv.blocked) {
    gated = { ok: true, skipped: 'interval_throttle', note: '距上次推送不足 90 分钟（约 ' + Math.ceil(itv.waitMs / 60000) + ' 分钟后）' };
    if (!due.length && !judgeDryRun) return gated;
  }

  const candidates = readPushCandidates({ actor, now: nowMs, strategy: env.TOMORROW_PUSH_SELECTION_STRATEGY, pushService, deliveryState });
  if (!candidates.ok) return { ok: false, code: 'storage_error', note: candidates.message };
  // P1 推送到期判据：到期任务进候选且到期优先（排在既有候选之前）。recent-first 候选读取
  // （openPushReview 上限 100）会漏掉窗口内老任务；已进候选的到期任务按原顺序去重不重复追加。
  // 候选管线启用时由管线自持候选准入口径（路由表），不在此旁路——路由表外任务不进候选。
  if (!pipelineEnabled) {
    const dueIds = new Set(due.map((row) => row.taskId));
    // 已在既有候选里的到期任务也标成到期提醒（走豁免口径），且排到最前
    // 关闭 pushNow：只保留到期提醒（pushRemind），主动开口候选不进入本轮。
    // 另：pushRemind 关闭时，到期任务也不得以「主动候选」身份绕过（用全部到期任务 id 排除）。
    const rest = allowProactive ? candidates.entries.filter((entry) => !dueIds.has(entry.taskId) && !dueIdSet.has(entry.taskId)) : [];
    candidates.entries = [...due.map((row) => ({ taskId: row.taskId, dueEntry: true })), ...(gated ? [] : rest)];
  } else {
    // 候选管线启用：准入仍由管线自持；这里只应用偏好分类——pushRemind 关闭则去掉到期任务，pushNow 关闭则只留到期任务（并标 dueEntry）。
    candidates.entries = candidates.entries
      .filter((entry) => (dueIdSet.has(entry.taskId) ? deliveryState.consent.pushRemind === true : allowProactive))
      .map((entry) => (dueIdSet.has(entry.taskId) ? { ...entry, dueEntry: true } : entry));
  }
  // M1 观察期：候选确定后先跑 L1 判断层并记录「推/不推 + reasonCode」，不 claim 不投递；
  // 真推路径（skill 判断/judgeSpeakForSend/额度/发送）在下面原样保留，仅由显式 PUSH_JUDGE_DRYRUN=0 启用。
  if (judgeDryRun) {
    return await observePushTick({ actor, env, nowMs, delivered, interrupted, deliveryState, pushService, candidates, gated });
  }
  const sent = [];
  const judgedByTask = new Map();
  const speak = { total: 0, allowed: 0, blocked: 0, baseline: 0, failClosed: 0, stats: null };
  const skipped = [...candidates.held, ...candidates.deduped.map(taskId => ({ taskId, reason: 'dedup' }))];
  let removed = 0;
  for (const entry of candidates.entries) {
    {
      // 发送前复验必须用【最新时钟】——发送过程时间会前进（注入时钟/真实耗时），
      // 用 tick 开头的 nowMs 会把"途中到期"判成未过期（T2.5 冻结契约）。
      const current = recheckPushCandidate({ actor, taskId: entry.taskId, now: Date.now() });
      if (!current.ok) return { ok: false, code: current.code, note: current.message, sent, skipped, removedSubscriptions: removed };
      if (current.hold) { skipped.push({ taskId: entry.taskId, hold: true, code: current.code, reason: current.reason, brakeRuleId:current.brakeRuleId, negotiable:current.negotiable, feedbackAction:current.feedbackAction }); continue; }
    }
    const dedupKey = pushService.dedupKeyOf({ actor, taskId: entry.taskId, nowMs });
    if (deliveryState.sentKeys.has(dedupKey)) { skipped.push({ taskId: entry.taskId, reason: 'dedup' }); continue; }
    const judged = await judgeSpeakForSend({ actor, taskId: entry.taskId, now: nowMs, llm });
    if (!judged.ok) return { ok: false, code: 'storage_error', note: judged.message, sent, skipped, removedSubscriptions: removed };
    judgedByTask.set(entry.taskId, judged);
    speak.total += 1;
    if (judged.stats) speak.stats = judged.stats;
    if (judged.allowed) speak.allowed += 1;
    else speak.blocked += 1;
    if (judged.failClosed) speak.failClosed += 1;
    if (judged.baseline) speak.baseline += 1;
    if (!judged.allowed) {
      skipped.push({ taskId: entry.taskId, reason: judged.reason, hold: false, speak: false, judged: true,
        ...(judged.failClosed ? { failClosed: true, code: judged.code } : { basis: judged.decision.basis, judgeReason: judged.decision.reason }) });
      continue;
    }
    const speakResult = judged.baseline
      ? { speak: true, judged: false, baseline: true, reason: judged.reason }
      : { speak: true, basis: judged.decision.basis, judged: true };
    // Judgment may await a model. A new mute, defer or suppression during that
    // await is authoritative before any reservation or provider request.
    const latest = recheckPushCandidate({ actor, taskId: entry.taskId, now: Date.now() });
    if (!latest.ok) return { ok: false, code: latest.code, note: latest.message, sent, skipped, removedSubscriptions: removed };
    if (latest.hold) {
      skipped.push({ taskId: entry.taskId, hold: true, code: latest.code, reason: latest.reason,
        brakeRuleId: latest.brakeRuleId, negotiable: latest.negotiable, feedbackAction: latest.feedbackAction });
      continue;
    }
    // Completion is the user's disposition, separate from successful worker execution.
    let currentTask;
    try { currentTask = storeForOwner(actor).tasks.get(entry.taskId); }
    catch {
      return { ok: false, code: 'storage_error', note: '无法核对任务最新处置，本轮停止发送',
        sent, skipped, removedSubscriptions: removed };
    }
    // ④「办完没有」统一用 isOpenTask：done/cancelled/archived/后台作业跑完 = 已闭合，发送前复验拦下
    if (!currentTask || !isOpenTask(currentTask)) {
      skipped.push({ taskId: entry.taskId, hold: true, code: currentTask ? 'task_done' : 'candidate_ineligible',
        reason: currentTask ? '这条任务已办完或已取消，停止提醒' : '任务已不在当前账号范围，本次不发送',
        canOverride: false });
      continue;
    }
    // P1-b 刚点过「延后」的 1 小时内不推：与 duePushTargets 同一口径，按最新处置 + 最新时钟再核一次
    // （延后可能发生在候选读取之后）。1 小时窗口过后本判据自动放行，回到既有处置/刹车判定。
    if (isSnoozedTask(currentTask, Date.now())) {
      skipped.push({ taskId: entry.taskId, hold: true, code: 'user_deferred',
        reason: '刚点了延后（1 小时内不推），到点提醒也先压着', canOverride: false });
      continue;
    }
    const attempt = { actor, taskId: entry.taskId, nowMs };
    try {
      const { held } = claimGuardianDelivery({ ...attempt, ...(entry.dueEntry ? { dailyCap: DUE_DAILY_CAP, minIntervalMs: 0 } : { dailyCap, minIntervalMs: MIN_INTERVAL_MS }) });
      if (held) { skipped.push({ taskId: entry.taskId, reason: held }); continue; }
      const r = await pushService.deliver({
        actor,
        // 正文给人看的任务名，不是内部 ID（此前通知里显示 plan-xxxx，用户不知道是什么事）
        payload: { title: 'Tomorrow 提醒', body: notificationBody(currentTask, !!entry.dueEntry) },
        target: taskNotificationUrl(entry.taskId),
        dedupKey,
        vapid: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        category: entry.dueEntry ? 'pushRemind' : 'pushNow',
        nowMs,
      });
      if (!r.ok) {
        settleGuardianDelivery({ ...attempt, outcome: r.code === 'push.delivery_unconfirmed' ? 'unknown' : 'failed' });
        return { ok: false, code: 'storage_error', note: r.message, sent, skipped, removedSubscriptions: removed };
      }
      removed += r.removed;
      // An intermediary timeout can arrive after the upstream accepted a push.
      const unknown = r.reason === 'delivery_unconfirmed';
      const outcome = r.sent > 0 ? 'sent' : unknown ? 'unknown' : 'failed';
      settleGuardianDelivery({ ...attempt, outcome });
      if (r.sent > 0) sent.push({ taskId: entry.taskId, subscriptions: r.sent, speak: speakResult,
        ...(r.failures?.length ? { failures: r.failures } : {}) });
      else skipped.push({ taskId: entry.taskId, reason: unknown ? 'delivery_unconfirmed' : r.reason || 'fail', failures: r.failures || [] });
    } catch {
      // A durable, unresolved claim remains in force if settlement was interrupted.
      return { ok: false, code: 'storage_error', note: '推送回执或额度无法核对，本轮停止', sent, skipped, removedSubscriptions: removed };
    }
  }
  // G3 ②③：真推结果落九态 + 重要度延迟账（开关默认关；写失败只影响账本，不影响返回契约）。
  try { recordRealTickOutcomes({ actor, env, nowMs, sent, skipped, judgedByTask }); } catch { /* 账本失败不改变本轮投递结论 */ }
  // A provider acceptance is not a device delivery receipt. Preserve the existing
  // per-actor ok/skip contract while exposing failed and uncertain transport states.
  const unconfirmed = skipped.some(row => row.reason === 'delivery_unconfirmed');
  const failed = skipped.some(row => row.reason === 'fail') || sent.some(row => row.failures?.length);
  const deliveryStatus = unconfirmed ? 'unconfirmed' : failed ? (sent.length ? 'partial' : 'failed') :
    sent.length ? 'accepted' : 'idle';
  return { ok: true, sent, skipped, removedSubscriptions: removed, speak, deliveryStatus, ...(gated ? { proactiveGated: gated.skipped } : {}),
    dayState: { deliveredToday: delivered + sent.length, interrupted } };
}

// 已读回写（G8 readToday）：notificationclick 由 sw 调，按 endpoint 反查 actor
export function markRead({ actor: viewer, endpoint, recipient, env = process.env, nowMs = Date.now() } = {}) {
  if (!endpoint) return { ok: false, error: 'endpoint required' };
  const actor = createPushService({ env }).interactionOwner({ actor: viewer, endpoint, recipient });
  if (!actor) return { ok: false, error: 'endpoint not subscribed' };
  const ds = readDayState({ actor, fields: ['readToday'] });
  const cur = Number((ds.ok && ds.values.readToday && ds.values.readToday.count) || 0);
  bumpDayState({ actor, field: 'readToday', value: { count: cur + 1, at: new Date(nowMs).toISOString() } });
  return { ok: true, actor, readToday: cur + 1 };
}

// G7 打扰感写入口：打断 AI 说话（前端）/ 滑掉通知（sw）→ interrupted+1
export function markInterrupted({ actor, endpoint, recipient, env = process.env, nowMs = Date.now() } = {}) {
  const target = endpoint ? createPushService({ env }).interactionOwner({ actor, endpoint, recipient }) : actor;
  if (!target) return { ok: false, error: 'actor or subscribed endpoint required' };
  const ds = readDayState({ actor: target, fields: ['interrupted'] });
  const cur = Number((ds.ok && ds.values.interrupted && ds.values.interrupted.count) || 0);
  bumpDayState({ actor: target, field: 'interrupted', value: { count: cur + 1, at: new Date(nowMs).toISOString() } });
  return { ok: true, actor: target, interrupted: cur + 1 };
}
