import { validateEvent, validateTagResult, SCHEMA_VERSION, TAG_RULE_VERSION } from './schema.mjs';

// P5-1 打标器（规则基线；LLM 预留未实现，默认关）
// 规则是【本项目设计选择】，不是 Today 内部实现观测（机制线索 B+）
export const TAG_RULES = {
  domain: (kind) => (kind === 'health' ? 'health' : 'work'),
  intent: (kind) => ({ diary: 'record', memory: 'record', calendar: 'decide', task: 'act' }[kind] ?? 'inform'),
  urgency: (kind) => ({ calendar: 'high', task: 'normal' }[kind] ?? 'low'),
};

export function tag(event) {
  const v = validateEvent(event);
  if (!v.ok) return { ok: false, errors: v.errors };
  const d = TAG_RULES.domain(event.kind);
  const i = TAG_RULES.intent(event.kind);
  const u = TAG_RULES.urgency(event.kind);
  const abstain = i === 'unknown';
  const result = {
    eventId: event.id,
    domain: d,
    intent: i,
    urgency: u,
    confidence: null, // 未校准，不作概率
    reasonCodes: ['rule:p5-1-rules-v1'],
    source: 'rule',
    abstain,
    ...(abstain ? { abstainReason: 'unknown_kind' } : {}),
    version: { schema: SCHEMA_VERSION, rule: TAG_RULE_VERSION },
  };
  const v2 = validateTagResult(result);
  if (!v2.ok) return { ok: false, errors: v2.errors };
  return { ok: true, result };
}