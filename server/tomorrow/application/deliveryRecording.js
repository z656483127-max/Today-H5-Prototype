// application/deliveryRecording.js —— 判断结果 → 九态 actOutcome + 重要度延迟账（G3 ②③，2026-12-11）
//
// 只由写路径调用（pushGuardian 观测期 tick / 真推 tick / 手动 push）；feed GET 不调用本模块（零写入）。
// 两个开关独立：TOMORROW_IMPORTANCE_LEDGER（延迟记账）、TOMORROW_DELIVERY_OUTCOME_JOURNAL（九态落库）。
// 两者都关时直接跳过多余存储读写（返回 skipped，调用方可忽略）。
import { traceEmit } from '../runtime/runLedger.js';
import { businessDayKey } from '../businessDay.js';
import { actOutcomeOf, actOutcomeOfObservation, applyImportanceDeferral } from '../deliveryOutcome.js';
import { deliveryOutcomeJournalEnabled, importanceLedgerEnabled, importanceDeferralMax } from '../pipelineFlags.js';
import { normalizeImportance, selectionOf } from '../contracts/pipelineStates.js';
import { recordDeliveryOutcome, readDeliveryOutcome } from '../../store/deliveryJournal.js';

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

// item：judge/decide.decideTask 的条目（id/decision/judgment/suppressed/executionStatus/disposition），
// 或 push 观测记录（taskId/pushState/judge）。dryRun=true 时「判推但本轮不发」记 pending（待执行）。
export function recordJudgedItem({ actor, item, now = Date.now(), env = process.env, source = 'push',
  dryRun = false, transport = null, reportActive = false, emit = null, runId = null } = {}) {
  const journalOn = deliveryOutcomeJournalEnabled(env);
  const ledgerOn = importanceLedgerEnabled(env);
  if (!journalOn && !ledgerOn) return { ok: false, skipped: true, reason: 'switch_off' };
  const itemId = text(item?.taskId) || text(item?.id);
  if (!text(actor) || !itemId) return { ok: false, code: 'delivery_recording.invalid_input' };
  const judgment = item?.judgment && typeof item.judgment === 'object' ? item.judgment : {};
  const decision = item?.decision ?? (item?.pushState === 'push' ? 'give_now'
    : item?.pushState === 'deferred_dnd' ? 'later'
      : item?.pushState === 'no_delivery' || item?.pushState === 'suppressed' ? 'skip' : '');
  const importance = judgment.importance ?? item?.importance ?? 'unknown';
  const previous = ledgerOn ? readDeliveryOutcome({ actor, itemId }) : null;
  // 两个开关独立：账本关 → 只记当前分类，不累计挂起次数（不把「没记账」写成 1 次）。
  const deferral = ledgerOn
    ? applyImportanceDeferral({ previous, importance, decision, max: importanceDeferralMax(env), now })
    : { importance: normalizeImportance(importance), selection: selectionOf({ importance, decision }),
      deferralCount: 0, pendingSince: null, abandoned: false, deferred: false, reasonCode: 'importance_not_tracked' };
  const mapped = dryRun
    ? (item?.pushState
      ? actOutcomeOfObservation({ pushState: item.pushState, importance, code: item?.reasonCode || judgment.code })
      : actOutcomeOf({ decision, code: judgment.code || item?.reasonCode, suppressed: item?.suppressed === true,
        status: item?.executionStatus, disposition: item?.disposition, importance }))
    : actOutcomeOf({
      decision, code: judgment.code || item?.reasonCode, suppressed: item?.suppressed === true,
      status: item?.executionStatus, disposition: item?.disposition, importance, transport, reportActive,
    });
  const dayKey = businessDayKey(now);
  let written = null;
  // 两个开关共用同一行（delivery_states）：账本单独打开也要落行（不落行就没有挂起计数可读）。
  if (journalOn || ledgerOn) {
    written = recordDeliveryOutcome({
      actor, itemId, itemKind: item?.taskId ? 'task' : 'candidate', outcome: mapped.outcome,
      decision, importance: deferral.importance, selection: deferral.selection,
      deferralCount: deferral.deferralCount, pendingSince: deferral.pendingSince,
      reasonCode: deferral.reasonCode === 'importance_deferral_exceeded' ? deferral.reasonCode : mapped.reasonCode,
      reason: text(item?.reason)?.slice(0, 500) ?? null,
      dayKey, source, now,
      route: judgment.decision ? { decision: judgment.decision, verdict: judgment.verdict, form: judgment.form } : null,
      meta: { importanceless: importance === 'unknown', dryRun, transport },
    });
    if (!written.ok) written = { ok: false, code: written.code };
  }
  // 运行事件统一走 traceEmit（runLedger 契约）；没有 emit 时只做一次空转发，不落新的 JSON 账。
  try {
    const trace = traceEmit({ actor, runId: runId || ('delivery:' + actor + ':' + dayKey), surface: 'delivery', ledger: null, emit });
    trace('delivery.outcome.recorded', {
      taskId: itemId, actOutcome: mapped.outcome, reasonCode: mapped.reasonCode,
      importance: deferral.importance, selection: deferral.selection, deferralCount: deferral.deferralCount,
      dryRun: dryRun === true, written: !!(written && written.ok),
    });
  } catch { /* 事件发射失败不影响主链 */ }
  return { ok: !!(written && written.ok) || !journalOn, skipped: false, deferral, outcome: mapped.outcome };
}

// 真推批次（guardian tick / 手动 push）→ 九态 + 延迟账。skipped 的原因码按 Today 语义归一：
//   delivery_unconfirmed→unknown；fail→not_run；task_done→canceled；hold/user_*→suppressed；
//   dedup/额度/间隔→deferred_dnd；判断层不允许→no_delivery（由 judged.decision 决定）。
export function recordPushBatchOutcomes({ actor, env = process.env, now = Date.now(), sent = [], skipped = [],
  judgedByTask = new Map(), source = 'push' } = {}) {
  if (!deliveryOutcomeJournalEnabled(env) && !importanceLedgerEnabled(env)) return { ok: false, skipped: true };
  for (const row of sent) {
    const judged = judgedByTask.get(row.taskId) || null;
    try {
      recordJudgedItem({ actor, env, now, source, transport: 'sent',
        item: { taskId: row.taskId, decision: judged?.decision || 'give_now', executionStatus: 'succeeded',
          judgment: { importance: judged?.importance ?? null, code: judged?.code || 'delivery_sent' } } });
    } catch { /* 单条账本失败不影响其它候选 */ }
  }
  for (const row of skipped) {
    const judged = judgedByTask.get(row.taskId) || null;
    const reason = String(row.reason || '');
    const transport = reason === 'delivery_unconfirmed' ? 'unconfirmed' : (reason === 'fail' ? 'failed' : null);
    const reportActive = row.code === 'user_report';
    const hold = row.hold === true;
    const decision = judged ? judged.decision
      : (hold || reason === 'dedup' ? 'skip' : 'later');
    const disposition = ['task_done', 'candidate_ineligible'].includes(row.code) ? 'done' : undefined;
    try {
      recordJudgedItem({ actor, env, now, source, transport, reportActive,
        item: { taskId: row.taskId, decision, disposition,
          suppressed: hold && !reportActive ? true : undefined,
          judgment: { importance: judged?.importance ?? null, code: row.code || judged?.code || reason || null },
          reason } });
    } catch { /* 单条账本失败不影响其它候选 */ }
  }
  return { ok: true };
}
