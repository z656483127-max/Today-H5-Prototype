// contracts/pipelineStates.js —— 投递九态 + 重要度延迟记账的共享值契约（G3 ②③，2026-12-11）
//
// 零依赖、零 IO 的纯值/纯函数表：L2（judge）、L3（store/deliveryJournal）、L4（application/feed、
// deliveryOutcome）、L5（presentation）共用同一枚举与同一映射，避免每层各写一套 4→9 映射。
// 与 server/tomorrow/deliveryStates.js 的 DELIVERY_STATES 必须一致（测试锁定）。
export const ACT_OUTCOMES = Object.freeze([
  'push', 'no_delivery', 'deferred_dnd', 'suppressed', 'pending',
  'quarantined', 'canceled', 'not_run', 'unknown',
]);

export const IMPORTANCE_LEVELS = Object.freeze(['important', 'not_important', 'unknown']);
export const IMPORTANCE_SELECTIONS = Object.freeze(['selected', 'pending_important', 'not_important', 'abandoned']);

const USER_CONSTRAINT = /^(?:user_|suppress|feedback_|muted)/i;
const EXEC_FAILED = /^(?:EXEC_FAILED|TASK_FAILED|EXECUTION_FAILED|RUN_FAILED)$/;
const TERMINAL_DISPOSITIONS = new Set(['done', 'cancelled', 'canceled', 'archived']);

export function isActOutcome(value) {
  return ACT_OUTCOMES.includes(value);
}

export function normalizeImportance(value) {
  return IMPORTANCE_LEVELS.includes(value) ? value : 'unknown';
}

// 判断结果（四态 decision 或 J 层 verdict 均可）→ 归一 decision。
export function normalizeDecision(value) {
  return ({ keep: 'give_now', reform: 'give_brief', defer: 'later', drop: 'skip' })[value] || value || '';
}

// selected = 现在给（give_now / give_brief 都是「给了」，形态另设）；pending_important = 重要但还在等；
// not_important = 判为不重要；abandoned = 不重要且超过延迟上限（放弃，不再占投递位）。
export function selectionOf({ importance, decision } = {}) {
  const level = normalizeImportance(importance);
  if (decision === 'give_now' || decision === 'give_brief') return 'selected';
  if (level === 'important') return 'pending_important';
  return 'not_important';
}

// 记一次延迟（只对未 selected 的项）。返回全量下一状态，写侧直接落库（不读旧值也能幂等重算）。
export function nextDeferral({ previous = null, importance, decision, max = 3, now = Date.now() } = {}) {
  const prev = previous && typeof previous === 'object' ? previous : {};
  const prevCount = Number.isSafeInteger(prev.deferralCount) && prev.deferralCount >= 0 ? prev.deferralCount : 0;
  const level = normalizeImportance(importance);
  const selection = selectionOf({ importance: level, decision });
  const at = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now()).toISOString();
  if (selection === 'selected') {
    return { importance: level, selection, deferralCount: prevCount, pendingSince: null, abandoned: false,
      deferred: false, reasonCode: 'importance_selected' };
  }
  const deferralCount = prevCount + 1;
  const pendingSince = typeof prev.pendingSince === 'string' ? prev.pendingSince : at;
  const abandoned = selection === 'not_important' && deferralCount > max;
  return {
    importance: level,
    selection: abandoned ? 'abandoned' : selection,
    deferralCount,
    pendingSince,
    abandoned,
    deferred: true,
    reasonCode: abandoned ? 'importance_deferral_exceeded' : 'importance_deferral_pending',
  };
}

// 反向清单（三张 id 清单，不删证据）：feed 端按最终 decision + 账本状态归组。
export function selectionLists(items = []) {
  const out = { selected: [], pendingImportant: [], notImportant: [], abandoned: [] };
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.id !== 'string') continue;
    const selection = item.judgment?.selection;
    if (selection === 'selected') out.selected.push(item.id);
    else if (selection === 'pending_important') out.pendingImportant.push(item.id);
    else if (selection === 'abandoned') out.abandoned.push(item.id);
    else out.notImportant.push(item.id);
  }
  return out;
}

// 九态映射：优先级 = 传输结果 > 质量隔离 > 用户约束 > 终态/执行失败 > 判断四态。
export function actOutcomeOf(input = {}) {
  const code = typeof input.code === 'string' ? input.code : '';
  const decision = normalizeDecision(input.decision ?? input.verdict);
  const importance = normalizeImportance(input.importance);
  const transport = input.transport || null;

  if (transport === 'unconfirmed') return { outcome: 'unknown', reasonCode: code || 'delivery_unconfirmed' };
  if (transport === 'failed') return { outcome: 'not_run', reasonCode: code || 'delivery_failed' };
  if (transport === 'sent') return { outcome: 'push', reasonCode: code || 'delivery_sent' };
  if (transport === 'canceled') return { outcome: 'canceled', reasonCode: code || 'delivery_canceled' };
  if (input.quarantined === true || input.reportActive === true) {
    return { outcome: 'quarantined', reasonCode: code || 'quality_quarantine' };
  }
  if (input.suppressed === true) return { outcome: 'suppressed', reasonCode: code || 'suppressed' };
  if (TERMINAL_DISPOSITIONS.has(String(input.disposition || ''))) {
    return { outcome: 'canceled', reasonCode: code || 'task_terminal' };
  }
  if (input.status !== undefined && input.status !== null && input.status !== 'succeeded') {
    return { outcome: 'not_run', reasonCode: code || 'execution_not_succeeded' };
  }

  if (decision === 'give_now' || decision === 'give_brief') return { outcome: 'push', reasonCode: code || 'act_push' };
  if (decision === 'later') {
    return importance === 'important'
      ? { outcome: 'pending', reasonCode: code || 'importance_pending' }
      : { outcome: 'deferred_dnd', reasonCode: code || 'act_deferred' };
  }
  if (decision === 'skip') {
    if (EXEC_FAILED.test(code)) return { outcome: 'not_run', reasonCode: code };
    if (USER_CONSTRAINT.test(code)) return { outcome: 'suppressed', reasonCode: code };
    return { outcome: 'no_delivery', reasonCode: code || 'act_no_delivery' };
  }
  return { outcome: 'unknown', reasonCode: code || 'act_unknown' };
}

// 观测期（dry_run）：判断层已经判「推」，但本轮不投递 → Today 的 pending（待执行），不是 push。
export function actOutcomeOfObservation({ pushState, importance, code = '' } = {}) {
  if (pushState === 'push') return { outcome: 'pending', reasonCode: code || 'dry_run_would_push' };
  const decision = pushState === 'deferred_dnd' ? 'later'
    : (pushState === 'no_delivery' || pushState === 'suppressed' ? 'skip' : '');
  return actOutcomeOf({ decision, importance, code, suppressed: pushState === 'suppressed' });
}

// feed 读侧投影：给条目补 actOutcome/importance/selection（不写库）。
export function deliveryJudgmentOf(item, { importance = null } = {}) {
  const level = normalizeImportance(importance ?? item?.judgment?.importance);
  const reportActive = Array.isArray(item?.judgment?.reasons)
    && item.judgment.reasons.some((reason) => reason && reason.code === 'OBJECT_REPORT');
  const { outcome, reasonCode } = actOutcomeOf({
    decision: item?.decision, code: item?.judgment?.code, suppressed: item?.suppressed === true,
    status: item?.executionStatus, disposition: item?.disposition, importance: level, reportActive,
  });
  return {
    actOutcome: outcome,
    actReasonCode: reasonCode,
    importance: level,
    selection: selectionOf({ importance: level, decision: item?.decision }),
  };
}
