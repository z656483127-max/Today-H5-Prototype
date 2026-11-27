import { validateProposal, SCHEMA_VERSION, ROUTE_RULE_VERSION, HIGH_IMPACT } from './schema.mjs';

// VOCAB-C3：本文件是 L2「期望 route」（意图走哪条执行管道），与 L1 准入（importance，未实现）、
// L3 呈现 decision（feed 四态）、L4 投递状态机（材料 act 9 态，规划）分层，勿混轴。
// 规格：target/VOCAB-判断与呈现状态词汇分层规格-v1.md
// P5-1 路由（规则基线）：标签组合 → 有限枚举动作/路由；只产 proposal，不执行
export const ROUTE_RULES = {
  record: { action: 'memory', route: 'pool' },
  decide: { action: 'ask', route: 'pool' },
  act:    { action: 'card',  route: 'fast' },
  inform: { action: 'card',  route: 'pool' },
};

export function route(tagResult) {
  if (!tagResult || tagResult.abstain) {
    return { ok: true, abstained: true, reason: tagResult && tagResult.abstainReason ? tagResult.abstainReason : 'abstain', reasonCode: 'tag_abstain', confidence: null };
  }
  const rule = ROUTE_RULES[tagResult.intent];
  if (!rule) return { ok: true, abstained: true, reason: 'no_route_rule_for_intent:' + tagResult.intent, reasonCode: 'no_route_rule_for_intent:' + tagResult.intent, confidence: null };
  const fast = tagResult.urgency === 'high' && tagResult.intent === 'act';
  const proposal = {
    id: 'prop-' + tagResult.eventId + '-' + Date.now().toString(36),
    eventIds: [tagResult.eventId],
    route: fast ? 'fast' : rule.route,
    action: rule.action,
    reason: 'rule p5-1-v1 (intent=' + tagResult.intent + ', urgency=' + tagResult.urgency + ')',
    // H5：机器可读原因码；confidence=null 表示规则确定性路由（不输出未校准的自信分数，OWN 诚实约束）
    reasonCode: 'rule_hit:intent=' + tagResult.intent + (fast ? '+urgency:high' : ''),
    confidence: null,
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