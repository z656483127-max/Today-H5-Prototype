// P5-0 契约冻结：六张版本化 schema + 校验器（纯函数，无副作用，无外部调用）
// 语义说明：这些标签/枚举是本项目的【设计选择】，不是对 Today 内部实现的观测结论（机制线索维持 B+）

export const SCHEMA_VERSION = 'p5-0.1.0';
export const TAG_RULE_VERSION = 'p5-1-rules-v1';
export const ROUTE_RULE_VERSION = 'p5-1-route-v1';

export const SOURCE = ['task','diary','memory','calendar','message','health','connector','synthetic'];
export const EVENT_SOURCE = ['synthetic','connector','user'];
export const DOMAIN = ['work','personal','health','finance','social','news','device','other'];
export const INTENT = ['inform','act','decide','record','unknown'];
export const URGENCY = ['low','normal','high','now'];
export const ROUTE = ['drop','pool','fast','merge','propose'];
export const ACTION = ['card','notify','todo','memory','diary','ask','ignore'];
export const DECISION_STATUS = ['proposed','approved','rejected','executed','abstained'];
export const FEEDBACK_KIND = ['useful','not_interested','adjust','report','correct','incorrect','uncertain'];
export const OUTCOME = ['deliver','no_delivery'];
export const TAG_SOURCE = ['rule','llm','rule_fallback'];
export const POLICY_SOURCE = ['rule','learned','manual'];
export const Q = { QUEUED: 'queued', PROCESSED: 'processed', AWAITING: 'awaiting', FOLLOWED_UP: 'followed_up', CANCELLED: 'cancelled', TIMEOUT: 'timeout' };
export const QUEUE_STATUS = Object.values(Q);
export const Q2 = { PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected', REVOKED: 'revoked' };
export const APPROVAL_STATUS = Object.values(Q2);
export const POLICY_EFFECT = ['drop','pool','fast','merge','card','notify','todo','memory','diary','ask','ignore'];
// 高影响动作：fail-closed，必须要求人工确认
export const HIGH_IMPACT = ['notify','todo','memory','diary','ask'];

const isStr = (v) => typeof v === 'string' && v.length > 0 && v.length <= 2048;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isArr = (v) => Array.isArray(v);
const isIso = (v) => isStr(v) && !Number.isNaN(Date.parse(v));
const inEnum = (v, e) => isStr(v) && e.includes(v);
const isNum01 = (v) => v === null || (typeof v === 'number' && v >= 0 && v <= 1);
const req = (errors, ok, msg) => { if (!ok) errors.push(msg); };

export function validateEvent(x) {
  const e = [];
  if (!isObj(x)) return { ok: false, errors: ['event: not an object'] };
  req(e, isStr(x.id), 'event.id required (string)');
  req(e, inEnum(x.kind, SOURCE), 'event.kind must be in SOURCE');
  req(e, inEnum(x.source, EVENT_SOURCE), 'event.source must be in EVENT_SOURCE');
  req(e, isIso(x.occurredAt), 'event.occurredAt must be ISO datetime');
  req(e, isObj(x.payload), 'event.payload required (object)');
  if (x.entities !== undefined) req(e, isArr(x.entities) && x.entities.every(isStr), 'event.entities must be string[]');
  if (x.permissions !== undefined) req(e, isArr(x.permissions) && x.permissions.every(isStr), 'event.permissions must be string[]');
  return { ok: e.length === 0, errors: e };
}

export function validateTagResult(x) {
  const e = [];
  if (!isObj(x)) return { ok: false, errors: ['tag: not an object'] };
  req(e, isStr(x.eventId), 'tag.eventId required');
  req(e, inEnum(x.domain, DOMAIN), 'tag.domain must be in DOMAIN');
  req(e, inEnum(x.intent, INTENT), 'tag.intent must be in INTENT');
  req(e, inEnum(x.urgency, URGENCY), 'tag.urgency must be in URGENCY');
  req(e, isNum01(x.confidence), 'tag.confidence must be null or 0..1 (uncalibrated → null)');
  req(e, inEnum(x.source, TAG_SOURCE), 'tag.source must be in TAG_SOURCE');
  req(e, typeof x.abstain === 'boolean', 'tag.abstain required (boolean)');
  if (x.abstain === true) req(e, isStr(x.abstainReason), 'tag.abstain=true requires abstainReason');
  req(e, isObj(x.version), 'tag.version required (object)');
  if (x.version) req(e, isStr(x.version.schema), 'tag.version.schema required');
  return { ok: e.length === 0, errors: e };
}

export function validateProposal(x) {
  const e = [];
  if (!isObj(x)) return { ok: false, errors: ['proposal: not an object'] };
  req(e, isStr(x.id), 'proposal.id required');
  req(e, isArr(x.eventIds) && x.eventIds.length >= 1 && x.eventIds.every(isStr), 'proposal.eventIds must be non-empty string[]');
  req(e, inEnum(x.route, ROUTE), 'proposal.route must be in ROUTE');
  req(e, inEnum(x.action, ACTION), 'proposal.action must be in ACTION');
  req(e, isStr(x.reason), 'proposal.reason required');
  req(e, isStr(x.policyVersion), 'proposal.policyVersion required');
  req(e, inEnum(x.status, DECISION_STATUS), 'proposal.status must be in DECISION_STATUS');
  req(e, typeof x.approvalRequired === 'boolean', 'proposal.approvalRequired required (boolean)');
  if (HIGH_IMPACT.includes(x.action)) req(e, x.approvalRequired === true, 'high-impact action requires approvalRequired=true (fail-closed)');
  if (x.topicId !== undefined) req(e, isStr(x.topicId), 'proposal.topicId must be string');
  if (x.permissionsRequired !== undefined) req(e, isArr(x.permissionsRequired) && x.permissionsRequired.every(isStr), 'proposal.permissionsRequired must be string[]');
  // H5：reasonCode（机器可读原因）与 confidence（null=规则确定性路由，非模型分数）为可选字段
  if (x.reasonCode !== undefined) req(e, isStr(x.reasonCode), 'proposal.reasonCode must be string');
  if (x.confidence !== undefined) req(e, x.confidence === null || (typeof x.confidence === 'number' && Number.isFinite(x.confidence) && x.confidence >= 0 && x.confidence <= 1), 'proposal.confidence must be null or number 0-1');
  return { ok: e.length === 0, errors: e };
}

export function validateFeedback(x) {
  const e = [];
  if (!isObj(x)) return { ok: false, errors: ['feedback: not an object'] };
  req(e, isStr(x.id), 'feedback.id required');
  req(e, isStr(x.decisionId), 'feedback.decisionId required');
  req(e, inEnum(x.kind, FEEDBACK_KIND), 'feedback.kind must be in FEEDBACK_KIND');
  req(e, isStr(x.policyVersion), 'feedback.policyVersion required');
  req(e, isIso(x.createdAt), 'feedback.createdAt must be ISO datetime');
  if (x.expectedOutcome !== undefined) req(e, inEnum(x.expectedOutcome, OUTCOME), 'feedback.expectedOutcome must be in OUTCOME');
  return { ok: e.length === 0, errors: e };
}

export function validatePolicyVersion(x) {
  const e = [];
  if (!isObj(x)) return { ok: false, errors: ['policy: not an object'] };
  req(e, isStr(x.version), 'policy.version required');
  req(e, isArr(x.rules) && x.rules.every((r) => isObj(r) && isStr(r.id) && inEnum(r.effect, POLICY_EFFECT)), 'policy.rules must be {id, effect in POLICY_EFFECT}[]');
  req(e, isIso(x.updatedAt), 'policy.updatedAt must be ISO datetime');
  req(e, inEnum(x.source, POLICY_SOURCE), 'policy.source must be in POLICY_SOURCE');
  if (x.prevVersion !== undefined) req(e, isStr(x.prevVersion), 'policy.prevVersion must be string');
  return { ok: e.length === 0, errors: e };
}

export function validateTrace(x) {
  const e = [];
  if (!isObj(x)) return { ok: false, errors: ['trace: not an object'] };
  req(e, isStr(x.id), 'trace.id required');
  req(e, isStr(x.correlationId), 'trace.correlationId required');
  req(e, isStr(x.policyVersion), 'trace.policyVersion required');
  req(e, isStr(x.status), 'trace.status required');
  req(e, inEnum(x.sourceType, TAG_SOURCE), 'trace.sourceType must be in TAG_SOURCE');
  req(e, isIso(x.at), 'trace.at must be ISO datetime');
  if (x.abstainReason !== undefined) req(e, isStr(x.abstainReason), 'trace.abstainReason must be string');
  if (x.causedBy !== undefined) req(e, isArr(x.causedBy) && x.causedBy.every(isStr), 'trace.causedBy must be string[]');
  return { ok: e.length === 0, errors: e };
}

export const validators = { event: validateEvent, tag: validateTagResult, proposal: validateProposal, feedback: validateFeedback, policy: validatePolicyVersion, trace: validateTrace };