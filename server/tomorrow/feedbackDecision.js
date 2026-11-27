// OWN policy: active scoped negative feedback reduces presentation intensity.
export const FEEDBACK_POLICY_VERSION = 1;

export function applyFeedbackDecision(decision, shadow) {
  const applied = decision === 'give_now' && shadow?.downgraded === true;
  return {
    decision: applied ? 'give_brief' : decision,
    policy: {
      version: FEEDBACK_POLICY_VERSION,
      applied,
      previousDecision: decision,
      reason: applied ? 'active_same_topic_feedback' : 'no_feedback_adjustment',
      feedbackIds: applied ? [...shadow.matchedFeedbackIds] : [],
      expiresAt: applied ? shadow.expiresAt : null,
    },
  };
}
