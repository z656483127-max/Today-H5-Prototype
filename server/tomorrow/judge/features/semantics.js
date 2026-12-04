// 5 语义特征计算（旁路评估用）——纯函数、零 IO、零模型调用。
// 契约：server/tomorrow/judge/contract/INPUT-MAP.md（rev2）
// 铁律：unknown 三态贯穿——"没有识别到依据"≠"不重要"；禁止 value||'low' 兜底吞 unknown。
import { createHash } from 'node:crypto';

export const IMPORTANCE_STATES = ['important', 'not_important', 'unknown'];
export const URGENCY_STATES = ['overdue', 'due_soon', 'scheduled', 'no_deadline', 'unknown'];
export const NOVELTY_STATES = ['first_seen', 'updated', 'duplicate', 'unknown'];
export const ACTION_STATES = ['actionable', 'needs_info', 'unavailable', 'unknown'];
export const EVIDENCE_STATES = ['provided', 'to_verify', 'missing', 'conflicting'];

function fingerprint(input) {
  // 确定性输入指纹：sha256(原文+截止+处置)——不用编造版本号
  return createHash('sha256').update(String(input)).digest('hex').slice(0, 16);
}

// F1 重要性：有依据的重要 / 有依据的不重要 / unknown
// 依据来源优先级：用户明确表达 > 关系增强 + 金额/截止规则证据 > 模型推断（本层不做）
export function importanceFeature({ text = '', explicitStance = null, relAdvice = null, deadline = null } = {}) {
  const t = String(text || '');
  const basis = [];
  // 有依据的不重要：用户明确表达（有原文证据）
  if (explicitStance === 'not_important' || /(?:不重要|无所谓|随便|不用管|小事)/u.test(t)) {
    return { value: 'not_important', basis: ['user_explicit'], evidenceRef: [] };
  }
  // 有依据的重要：用户明确表达
  if (explicitStance === 'important' || /(?:很重要|必须|务必|一定(?:要|得)|关键)/u.test(t)) {
    basis.push('user_explicit');
    return { value: 'important', basis, evidenceRef: [] };
  }
  // 关系增强（relationAdvice：核心关系+完整→重要依据之一）
  if (relAdvice && relAdvice.core && relAdvice.form === 'full') {
    basis.push('relation_core');
  }
  // 规则证据：金额/截止关键词（有原文可定位）
  const ruleHit = t.match(/(?:报价|合同|评审|截止|月底|报销|付款|面试|医院|考试|客户|上线|封版|交付|签约|急)/u);
  if (ruleHit) {
    basis.push('rule_keyword:' + ruleHit[0]);
    return { value: 'important', basis, evidenceRef: [] };
  }
  // 无明确依据 → unknown（不是不重要！）
  return { value: 'unknown', basis: [], evidenceRef: [] };
}

// F2 紧急性：windowOf(task, nowMs) 的语义映射（契约 rev2：实际函数是 windowOf，输入任务时间）
export function urgencyFeature({ dueAt = null, nowMs = Date.now() } = {}) {
  if (dueAt === null || dueAt === undefined) return { value: 'no_deadline', basis: ['no_deadline'] };
  const due = new Date(dueAt).getTime();
  if (Number.isNaN(due)) return { value: 'unknown', basis: ['unparseable_due'] };
  const delta = due - nowMs;
  if (delta < 0) return { value: 'overdue', basis: ['past_due'], deltaMs: delta };
  if (delta <= 24 * 3600 * 1000) return { value: 'due_soon', basis: ['within_24h'], deltaMs: delta };
  return { value: 'scheduled', basis: ['future'], deltaMs: delta };
}

// F3 新颖性（旁路）：identityKey 只是关联依据，不是权威
// 权威 = 当前账号 + 同对象/同主题 + 指定时间范围的历史比较 + 内容/版本差异
export function noveltyFeature({ owner = null, identityKey = null, history = [], contentHash = null, windowMs = 7 * 24 * 3600 * 1000, nowMs = Date.now() } = {}) {
  if (!owner || !identityKey) return { value: 'unknown', basis: ['missing_scope'] };
  // 同账号、同 identityKey、时间窗口内的历史
  const same = history.filter(h => {
    const t = typeof h.observedAt === 'string' ? Date.parse(h.observedAt) : (h.observedAt || 0);
    return h.owner === owner && h.identityKey === identityKey && Number.isFinite(t) && (nowMs - t) <= windowMs;
  });
  if (same.length === 0) {
    // 无法可靠匹配（历史缺失/范围外）→ unknown；有完整历史且确实无 → first_seen
    const hasHistoryCoverage = history.some(h => h.owner === owner);
    if (!hasHistoryCoverage) return { value: 'unknown', basis: ['no_history_coverage'] };
    return { value: 'first_seen', basis: ['no_match_in_window'] };
  }
  const latest = same.sort((a, b) => (b.observedAt || 0) - (a.observedAt || 0))[0];
  if (contentHash && latest.contentHash && contentHash !== latest.contentHash) {
    return { value: 'updated', basis: ['content_changed'] };
  }
  return { value: 'duplicate', basis: ['same_content'] };
}

// F4 可行动性：≠ cap（cap=要多少精力；F4=有没有明确下一步）
export function actionabilityFeature({ gaps = null, toolsAvailable = null } = {}) {
  if (gaps === null || toolsAvailable === null) return { value: 'unknown', basis: ['no_input'] };
  const missing = Array.isArray(gaps) ? gaps.filter(g => g && g.missing).length : gaps;
  if (missing === 0 && toolsAvailable === true) return { value: 'actionable', basis: ['no_gaps', 'tools_ready'] };
  if (missing > 0) return { value: 'needs_info', basis: ['gaps:' + missing] };
  if (toolsAvailable === false) return { value: 'unavailable', basis: ['no_tool'] };
  return { value: 'unknown', basis: ['indeterminate'] };
}

// F5 证据状态：复用 evidence.js 的 freshUntil（不新建第二套证据真相）
export function evidenceStatusFeature({ evidence = [] } = {}) {
  if (!Array.isArray(evidence) || evidence.length === 0) return { value: 'missing', basis: ['no_evidence'] };
  const nowMs = Date.now();
  const byKey = new Map();
  for (const e of evidence) { if (!e || !e.claimKey) continue; const k = e.claimKey; const v = e.claimValue ?? e.quote ?? 'same'; if (byKey.has(k) && byKey.get(k) !== v) { byKey.set('__conflict__', true); } else if (!byKey.has(k)) { byKey.set(k, v); } }
  const conflicts = byKey.has('__conflict__');
  if (conflicts) return { value: 'conflicting', basis: ['claim_conflict'] };
  const stale = evidence.filter(e => e && e.freshUntil && new Date(e.freshUntil).getTime() < nowMs);
  if (stale.length === evidence.length) return { value: 'to_verify', basis: ['all_stale'] };
  if (stale.length > 0) return { value: 'to_verify', basis: ['partial_stale'] };
  return { value: 'provided', basis: ['fresh_evidence'] };
}

// 组合特征（一次算齐 5 项 + 版本绑定）
export function evaluateFeatures(input = {}) {
  const nowMs = input.nowMs || Date.now();
  const fp = fingerprint(JSON.stringify([input.text || '', input.dueAt || null, input.disposition || '']));
  const features = {
    importance: importanceFeature(input),
    urgency: urgencyFeature({ dueAt: input.dueAt, nowMs }),
    novelty: noveltyFeature(input),
    actionability: actionabilityFeature(input),
    evidenceStatus: evidenceStatusFeature({ evidence: input.evidence }),
  };
  const bindings = {
    basis: 'rule',            // 本层纯规则；模型推断在上游落库后以 basis:'model' 传入
    inputFingerprint: fp,
    ruleVersion: 'features.v1',
    evaluatedAt: new Date(nowMs).toISOString(),
    validUntil: null,          // null ≠ 永不过期：读取时仍查输入指纹与证据新鲜度（契约 rev2）
  };
  return { features, bindings };
}
