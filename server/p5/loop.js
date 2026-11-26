import { validatePolicyVersion, validateProposal, validateTrace, validateFeedback } from './schema.mjs';
import { feedbackExists, recordFeedback, upsertPolicy, _applyDecisionInTx } from './store.js';

// P5-4 回流（事务原子；设计选择声明版）
export function evolvePolicy(current, fb) {
  if (fb.kind === 'report') return { changed: false, reason: 'rejected: report feedback does not evolve policy' };
  if (fb.kind !== 'not_interested') return { changed: false, reason: 'no_change: kind=' + fb.kind };
  const m = String(current.version || 'v0').match(/(\d+)$/);
  const n = m ? Number(m[1]) + 1 : 2;
  const next = {
    version: 'v' + n,
    rules: (current.rules || []).map((r) => ({ ...r, effect: r.effect === 'fast' ? 'pool' : r.effect })),
    source: 'learned',
    prevVersion: current.version,
    updatedAt: new Date().toISOString(),
  };
  return { changed: true, policy: next };
}

export function policyRoute(policy, proposal) {
  const downgraded = (policy.rules || []).some((r) => r.effect === 'pool');
  return proposal.route === 'fast' && downgraded ? 'pool' : proposal.route;
}

export function applyFeedbackLoop(db, { proposal, trace, feedback, currentPolicy }) {
  const vf = validateFeedback(feedback); if (!vf.ok) return { ok: false, errors: vf.errors };
  const vp = validateProposal(proposal); if (!vp.ok) return { ok: false, errors: vp.errors };
  // 关联校验（Codex P1-1）
  if (feedback.decisionId !== proposal.id) return { ok: false, error: 'rejected: feedback.decisionId does not match proposal.id' };
  if (feedback.policyVersion !== proposal.policyVersion) return { ok: false, error: 'rejected: feedback.policyVersion does not match proposal.policyVersion' };
  // 幂等（Codex P1-3）
  if (feedbackExists(db, feedback.id)) return { ok: true, duplicate: true, reason: 'feedback already applied' };
  const ev = evolvePolicy(currentPolicy, feedback);
  if (!ev.changed) { recordFeedback(db, feedback); return { ok: true, policyChanged: false, reason: ev.reason }; }
  const vp2 = validatePolicyVersion(ev.policy); if (!vp2.ok) return { ok: false, error: 'rejected: invalid evolved policy', errors: vp2.errors };
  const reDecision = { ...proposal, id: 'prop2-' + proposal.id, policyVersion: ev.policy.version, route: policyRoute(ev.policy, proposal), status: 'proposed', traceId: 'trace2-' + trace.id };
  const trace2 = { ...trace, id: 'trace2-' + trace.id, correlationId: trace.correlationId, policyVersion: ev.policy.version, causedBy: [trace.id], at: new Date().toISOString() };
  const vp3 = validateProposal(reDecision); if (!vp3.ok) return { ok: false, errors: vp3.errors };
  const vt2 = validateTrace(trace2); if (!vt2.ok) return { ok: false, errors: vt2.errors };
  // 事务原子（Codex P1-2）：反馈+策略+再决策 同生同灭
  db.exec('BEGIN');
  try {
    recordFeedback(db, feedback);
    upsertPolicy(db, ev.policy);
    const applied = _applyDecisionInTx(db, { proposal: reDecision, trace: trace2 });
    if (!applied.ok) { db.exec('ROLLBACK'); return { ok: false, error: applied.error || 're-decision failed', detail: applied }; }
    db.exec('COMMIT');
    return { ok: true, policyChanged: true, newPolicyVersion: ev.policy.version, reDecision, applied };
  } catch (e) { try { db.exec('ROLLBACK'); } catch (r) {} return { ok: false, error: String(e && e.message).slice(0, 200) }; }
}