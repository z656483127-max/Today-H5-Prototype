// 记忆质量统计 + 只读主题规则预览 + 可选规则回填（W3 · 2026-12-14，L4，确定性、零模型调用）。
// 对应 GET /api/tomorrow/memory/quality（owner 隔离）；契约见 docs/plan/2026-12-14-记忆质量-第二轮.md。
// 口径：
//   · total/themed/unlabeled 以本人 store 里**全部事实**为准（含已失效/被取代的，因为质量盘点看全量）；themed = 有词表内 topic。
//   · types 固定给出 fact/goal/taboo/preference 四个键（当前存储只有 fact/goal/taboo，preference 预留 0），另附观测到的其它类型。
//   · pendingCount 以 extract-pending.json 里本人候选为准（只读原始文件；不存在=0，读不了=null 并 note）。
//   · duplicateGroups = 规则合并 mergeDuplicates 阈值（二元组相似度 ≥ 0.6）能命中的重复组（只读，不合并）。
//   · mergeCandidates = [0.3, 0.6) 之间、需交模型判同义的候选对（依赖模型，本批不跑；只列候选）。
//   · topicRules = 在 memory/topics.js 的保守规则下，只读预估的 before/after；不写盘、不改正文。
// 可选写回只有 applyRuleTopics：只写 topic/topicAt/topicText 标签（text/version/updatedAt 不变；幂等，第二次 0 条）。
import fs from 'node:fs';
import path from 'node:path';
import { createMemoryStore } from '../memory.js';
import { ruleTopicPlan } from '../memory/topics.js';
import { mergeCandidates as pickModelCandidates, bigrams, overlap } from '../memory/mergeCandidates.js';

export const RULE_MERGE_THRESHOLD = 0.6;
export const QUALITY_NOTES = Object.freeze([
  '主题来自事实的 topic 字段（词表 lib/memory-themes.js）；topicRules 是 memory/topics.js 保守规则的只读预估（before/after），不写盘、不改正文。',
  'pendingCount 来自 extract-pending.json 本人候选；历史遗留 pending 本批不自动清理（垃圾过滤只挡新入队候选）。',
  'MERGE：规则合并 mergeDuplicates（阈值 0.6）只在旧直写链路 chat/admission.js 自动记忆提交后触发；模型判同义（mergeChosen）依赖模型，本批不验证。duplicateGroups/mergeCandidates 仅只读候选。',
]);

const ratioOf = (themed, total) => (total > 0 ? Math.round((themed / total) * 10000) / 10000 : 0);
const clip = (v, n) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const isActive = (f, now) => f.expiresAt == null || Number(f.expiresAt) > now;

function typesOf(facts) {
  const types = { fact: 0, goal: 0, taboo: 0, preference: 0 };
  for (const f of facts) {
    const t = f && f.type ? String(f.type) : 'fact';
    types[t] = (types[t] || 0) + 1;
  }
  return types;
}

function duplicateAnalysis(facts, now) {
  const pool = (Array.isArray(facts) ? facts : []).filter((f) => f && f.factId && typeof f.text === 'string'
    && (f.type === 'goal' || (f.type || 'fact') === 'fact') && f.scope === 'global' && (f.subject || 'self') === 'self'
    && f.certainty !== 'denied' && f.provenance !== 'nightly_inference' && isActive(f, now));
  const grams = new Map(pool.map((f) => [f.factId, bigrams(f.text)]));
  const parent = new Map(pool.map((f) => [f.factId, f.factId]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  const modelPairs = [];
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i], b = pool[j];
      if ((a.notSameAs || []).includes(b.factId) || (b.notSameAs || []).includes(a.factId)) continue;
      const sim = overlap(grams.get(a.factId), grams.get(b.factId));
      if (sim >= RULE_MERGE_THRESHOLD) union(a.factId, b.factId);
    }
  }
  const groups = new Map();
  for (const f of pool) { const r = find(f.factId); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(f); }
  const duplicateGroups = [...groups.values()].filter((g) => g.length > 1).map((g) => ({ factIds: g.map((f) => f.factId), texts: g.map((f) => clip(f.text, 80)), sim: Math.round(Math.max(...g.flatMap((a) => g.filter((b) => a !== b).map((b) => overlap(grams.get(a.factId), grams.get(b.factId))))) * 100) / 100 }))
    .sort((a, b) => b.factIds.length - a.factIds.length || b.sim - a.sim);
  for (const p of pickModelCandidates(pool, { max: 20 })) modelPairs.push({ a: p.a.factId, b: p.b.factId, sim: p.sim });
  return { duplicateGroups, mergeCandidates: modelPairs };
}

/** 纯统计（证据脚本可对任意 owner 的事实数组复用）：不含 pending。 */
export function analyzeMemoryFacts(facts, { now = Date.now() } = {}) {
  const list = Array.isArray(facts) ? facts.filter(Boolean) : [];
  const total = list.length;
  const themed = list.filter((f) => typeof f.topic === 'string' && f.topic).length;
  const unlabeled = total - themed;
  const plan = ruleTopicPlan(list, { now });
  const plannedIds = new Set(plan.map((p) => p.factId));
  const afterThemed = list.filter((f) => (typeof f.topic === 'string' && f.topic) || plannedIds.has(f.factId)).length;
  const byTopic = {};
  for (const p of plan) byTopic[p.topic] = (byTopic[p.topic] || 0) + 1;
  const { duplicateGroups, mergeCandidates } = duplicateAnalysis(list, now);
  return {
    total, themed, unlabeled, unlabeledRatio: ratioOf(themed, total),
    types: typesOf(list),
    duplicateGroups, mergeCandidates,
    topicRules: {
      wouldLabel: plan.length,
      themedAfter: afterThemed,
      unlabeledAfter: total - afterThemed,
      unlabeledRatioAfter: ratioOf(afterThemed, total),
      byTopic,
    },
  };
}

/** 本人 pending 候选数（extract-pending.json 原始文件；按 actor 过滤）。 */
export function pendingCountFor(actor, { env = process.env } = {}) {
  const file = env.TOMORROW_EXTRACT_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'extract-pending.json');
  try {
    if (!fs.existsSync(file)) return { count: 0, ok: true, note: null };
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!state || state.version !== 1 || !Array.isArray(state.pending)) return { count: null, ok: false, note: 'extract-pending.json 格式不支持，pendingCount 记 null' };
    return { count: state.pending.filter((p) => p && p.actor === actor).length, ok: true, note: null };
  } catch { return { count: null, ok: false, note: 'extract-pending.json 不可读，pendingCount 记 null' }; }
}

/** GET /api/tomorrow/memory/quality 的聚合入口（owner 隔离、只读）。 */
export function memoryQualityFor(actor, deps = {}) {
  if (!validActor(actor)) return { ok: false, code: 'invalid_input', message: 'actor required' };
  const env = deps.env || process.env;
  const now = typeof deps.now === 'function' ? deps.now() : (Number.isFinite(deps.now) ? deps.now : Date.now());
  const store = deps.store || createMemoryStore();
  let state;
  try {
    const snap = store.profileSnapshot(actor);
    if (!snap || !snap.ok) return { ok: false, code: 'storage_error', message: '记忆质量统计失败，请重试' };
    state = snap.state;
  } catch { return { ok: false, code: 'storage_error', message: '记忆质量统计失败，请重试' }; }
  const stats = analyzeMemoryFacts((state.facts || []).filter((f) => f && f.actor === actor), { now });
  const pending = deps.pendingCount !== undefined
    ? { count: Number.isInteger(deps.pendingCount) ? deps.pendingCount : null, ok: true, note: null }
    : pendingCountFor(actor, { env });
  const notes = [...QUALITY_NOTES];
  if (pending.note) notes.push(pending.note);
  const body = {
    object: 'memoryQuality',
    ...stats,
    pendingCount: pending.count,
    active: (() => { const activeFacts = (state.facts || []).filter((f) => f && f.actor === actor && isActive(f, now)); const t = activeFacts.filter((f) => f.topic).length; return { total: activeFacts.length, themed: t, unlabeled: activeFacts.length - t, unlabeledRatio: ratioOf(t, activeFacts.length) }; })(),
    notes,
  };
  return { ok: true, body };
}

/**
 * 规则主题回填（只写 topic/topicAt/topicText 标签；可 dryRun）。幂等：已带 topic 的跳过，第二次 0 条。
 * 用于副本验证/运维手动回填；GET quality 不调用它（只读）。
 */
export function applyRuleTopics(actor, { store = createMemoryStore(), now = Date.now(), dryRun = false } = {}) {
  if (!validActor(actor)) return { ok: false, code: 'invalid_input', message: 'actor required' };
  let snap;
  try { snap = store.profileSnapshot(actor); } catch { return { ok: false, code: 'storage_error', message: '记忆存储不可读' }; }
  if (!snap || !snap.ok) return { ok: false, code: 'storage_error', message: '记忆存储不可读' };
  const facts = (snap.state.facts || []).filter((f) => f && f.actor === actor);
  const plan = ruleTopicPlan(facts, { now });
  const items = plan.map((p) => ({ factId: p.factId, topic: p.topic }));
  if (dryRun || !items.length) return { ok: true, actor, dryRun, wouldLabel: items.length, labeled: [], items };
  if (typeof store.labelTopics !== 'function') return { ok: false, code: 'storage_error', message: 'store 不支持 labelTopics' };
  const r = store.labelTopics(actor, items, { writer: 'steward' });
  if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'storage_error', message: (r && r.message) || '主题回填失败' };
  return { ok: true, actor, dryRun: false, wouldLabel: items.length, labeled: r.labeled || [], items };
}

export default { memoryQualityFor, analyzeMemoryFacts, pendingCountFor, applyRuleTopics };
