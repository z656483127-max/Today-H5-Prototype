import { validatePolicyVersion, validateProposal, validateTrace, validateFeedback } from './schema.mjs';
import { recordFeedback, upsertPolicy, applyDecision } from './store.js';

// P5-4（N11）回流：反馈 → 策略演化 → 再决策（L2 最小闭环，全部规则确定）
// 演化规则（设计选择，声明版）：
//   not_interested → 把 fast 降为 pool（降低曝光），版本 +1
//   useful / adjust / correct / incorrect / uncertain → 策略不变（返回 null，记录 no_change）
//   report → 拒绝演化（fail-closed，记录 rejected）
export function evolvePolicy(current, fb) {
  if (fb.kind === 'report') {
    return { changed: false, reason: 'rejected: report feedback does not evolve policy' };
  }
  if (fb.kind !== 'not_interested') {
    return { changed: false, reason: 'no_change: kind=' + fb.kind };
  }
  const v = String(Number((current.version || 'v0').replace(/\D/g, '') || 0) + 1);
  const next = {
    version: 'v' + v,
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
  const vf = validateFeedback(feedback);
  if (!vf.ok) return { ok: false, errors: vf.errors };
  const vp = validateProposal(proposal);
  if (!vp.ok) return { ok: false, errors: vp.errors };
  recordFeedback(db, feedback);
  const ev = evolvePolicy(currentPolicy, feedback);
  if (!ev.changed) {
    return { ok: true, policyChanged: false, reason: ev.reason };
  }
  const vp2 = validatePolicyVersion(ev.policy);
  if (!vp2.ok) return { ok: false, error: 'rejected: invalid evolved policy', errors: vp2.errors };
  upsertPolicy(db, ev.policy);
  const reDecision = {
    ...proposal,
    id: 'prop2-' + proposal.id,
    policyVersion: ev.policy.version,
    route: policyRoute(ev.policy, proposal),
    status: 'proposed',
    traceId: 'trace2-' + trace.id,
  };
  const trace2 = {
    ...trace,
    id: 'trace2-' + trace.id,
    correlationId: trace.correlationId,
    causedBy: [trace.id],
    at: new Date().toISOString(),
  };
  const vp3 = validateProposal(reDecision);
  const vt2 = validateTrace(trace2);
  if (!vp3.ok) return { ok: false, errors: vp3.errors };
  if (!vt2.ok) return { ok: false, errors: vt2.errors };
  const applied = applyDecision(db, { proposal: reDecision, trace: trace2 });
  return { ok: true, policyChanged: true, newPolicyVersion: ev.policy.version, reDecision, applied };
}