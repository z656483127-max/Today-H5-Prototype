import { validateProposal, SCHEMA_VERSION, ROUTE_RULE_VERSION, HIGH_IMPACT } from './schema.mjs';

// P5-1 路由（规则基线）：标签组合 → 有限枚举动作/路由；只产 proposal，不执行
export const ROUTE_RULES = {
  record: { action: 'memory', route: 'pool' },
  decide: { action: 'ask', route: 'pool' },
  act:    { action: 'card',  route: 'fast' },
  inform: { action: 'card',  route: 'pool' },
};

export function route(tagResult) {
  if (!tagResult || tagResult.abstain) {
    return { ok: true, abstained: true, reason: tagResult && tagResult.abstainReason ? tagResult.abstainReason : 'abstain' };
  }
  const rule = ROUTE_RULES[tagResult.intent];
  if (!rule) return { ok: true, abstained: true, reason: 'no_route_rule_for_intent:' + tagResult.intent };
  const proposal = {
    id: 'prop-' + tagResult.eventId + '-' + Date.now().toString(36),
    eventIds: [tagResult.eventId],
    route: tagResult.urgency === 'high' && tagResult.intent === 'act' ? 'fast' : rule.route,
    action: rule.action,
    reason: 'rule p5-1-v1 (intent=' + tagResult.intent + ', urgency=' + tagResult.urgency + ')',
    policyVersion: 'p5-policy-v1',
    status: 'proposed',
    approvalRequired: HIGH_IMPACT.includes(rule.action),
    permissionsRequired: HIGH_IMPACT.includes(rule.action) ? ['human-confirm'] : undefined,
    traceId: 'trace-' + tagResult.eventId,
    version: { schema: SCHEMA_VERSION, routeRule: ROUTE_RULE_VERSION },
  };
  const v = validateProposal(proposal);
  if (!v.ok) return { ok: false, errors: v.errors };
  return { ok: true, proposal };
}