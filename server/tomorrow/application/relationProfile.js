// P1-F 关系人画像只读聚合（L4）：按关系图谱里「我 → 某人」的人物节点（name + aliases）聚合 subject=other 的事实。
// 只读：读记忆事实（L3 memory store）、关系图（L3 relationGraph）、屏蔽规则（L4 taboosAdmin 门面）；不写任何存储、不调模型。
// 红线（与 memory/tier.js / memory/summaryService.js 同口径，不改现有 tier/prompt）：
//   · subject='other' 永不常驻：本模块只提供只读结构，默认不注入任何提示词；
//   · 只返回 other 事实；self/agent 事实即使提到同一人也绝不进组；
//   · 排除 taboo/denied/inferred/已过期（含 supersede 后 expiresAt=当时）/被屏蔽规则挡住的条目；
//   · 敏感标签：显式 sensitivity 标注且 sensitivityText===text 时以标签为准（非 normal 排除）；未标注或标注过期按
//     isSensitiveMemory 的规则兜底（subject=other → others_privacy，宁严勿松，一律排除）。
//   · 有界：≤20 人、每人 ≤8 条、每段正文 ≤200 字、别名/主题/字段长度均有上限；超出的读不到正文，只计数。
// 归属口径：人物节点来自 personEntities(edges, actor)（已排除 suppressed 人物且只看「我/actor → 某人」的边）。
//   命中方式 = 事实正文（去空白/小写归一）包含节点的 name 或 aliases（≥2 字）；关系叫法里只有「唯一亲属称谓」
//   （妈妈/老婆/爸爸…）算可匹配别名，同事/朋友/客户/医生这类泛称只展示不拿来匹配（防「我朋友小李」被错归到王莉莉）。
//   一条事实提到多人 → 同时进入多个人物组（每人 count 各 +1）；未命中任何人物的事实落在 unlinked（仅计数+有界明细）。
//   按人分组仅代表「正文提到该人」，不是对事实主体的语义判定；未入图谱的人（如李经理/王总）不会臆造关系。
import { createMemoryStore } from '../memory.js';
import { createRelationStore } from '../relationGraph.js';
import { personEntities, UNIQUE_KIN, kinKey } from '../memory/personEntity.js';
import { createSuppressionStore } from './taboosAdmin.js';

export const RELATION_PROFILE_OBJECT = 'memoryRelationProfile';

// 输出硬上限（新增接口契约；越界部分只进 counts/omitted，不返回正文）。
export const RELATION_PROFILE_LIMITS = Object.freeze({
  people: 20,
  factsPerPerson: 8,
  unlinkedFacts: 8,
  textChars: 200,
  nameChars: 40,
  aliasChars: 20,
  aliasesPerPerson: 8,
  relationChars: 20,
  relationsPerPerson: 3,
  topicChars: 12,
  topicsPerPerson: 5,
});

const OTHER = 'other';
const FACT_TYPES = new Set(['fact', 'goal', undefined, null]);
const CERTAINTIES = new Set(['stated', 'confirmed']);
const DEPTHS = new Set(['core', 'peripheral', 'stranger']);
const STATUSES = new Set(['active', 'former']);

const normText = (v) => String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase();
const charLen = (s) => Array.from(String(s == null ? '' : s)).length;
const str = (v) => (typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim()));

// 单行化 + 按 Unicode code point 截断（'…' 计入上限），保证每段 ≤ max 字。
function clip(v, max) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (charLen(s) <= max) return s;
  return Array.from(s).slice(0, Math.max(0, max - 1)).join('') + '…';
}

function parseMs(v) {
  const t = typeof v === 'number' ? v : Date.parse(String(v || ''));
  return Number.isFinite(t) && t > 0 ? t : 0;
}

function atMsOf(f) {
  return parseMs(f && f.updatedAt) || parseMs(f && f.createdAt);
}

function isoOfMs(ms) {
  return ms > 0 ? new Date(ms).toISOString() : '';
}

function topicOf(f) {
  return str(f && (f.topic || f.theme || f.domain));
}

// 与 memory/summaryService.js 的 isSensitiveMemory 对 subject=other 完全等价：
//   · 有匹配正文的显式标签 → 以模型标签为准（normal 才可能返回）；
//   · 其它（未标注/正文已改/标签失效）→ 规则兜底 sensitivityOf(text, domain, 'other') 恒为 others_privacy，宁严勿松排除。
// 不直接 import summaryService：避免在只读聚合里拉起 modelAccess/kernel/scheduler 依赖（也少一条 L4→L3 链）。
export function isSensitiveOtherFact(f) {
  if (!f || f.subject !== OTHER) return true;
  if (typeof f.sensitivity === 'string' && f.sensitivityText === f.text) return f.sensitivity !== 'normal';
  return true;
}

// 与 memory/extractConfirmation.js injectableFacts + suppression.checkSuppression 同口径的屏蔽拦截：
// theme/global 规则按 topic 命中事实的 theme/topic，或命中整段/前 120 字正文（别再提那句）；task 规则按 taskId。
function suppressionBlocked(f, rules, nowMs) {
  if (!Array.isArray(rules) || !rules.length) return false;
  const text = String(f.text || '');
  for (const r of rules) {
    if (!r || r.revokedAt) continue;
    const exp = parseMs(r.expiresAt);
    if (!(exp > nowMs)) continue;
    if (r.scope === 'task') {
      if (r.taskId && f.taskId && r.taskId === f.taskId) return true;
      continue;
    }
    if (r.scope !== 'theme' && r.scope !== 'global') continue;
    const topic = str(r.topic);
    if (!topic) {
      if (r.scope === 'global') return true; // 全局屏蔽（不带 topic）= 全挡
      continue;
    }
    if (topic === str(f.theme) || topic === str(f.topic) || topic === text || topic === text.slice(0, 120)) return true;
  }
  return false;
}

// 一条 other 事实的排除原因（'' = 可返回）；顺序固定，counts.excluded 每类只计一次。
function exclusionOf(f, rules, nowMs) {
  if (!f || typeof f.text !== 'string' || !f.text.trim()) return 'invalid';
  if (f.type === 'taboo') return 'taboo';
  if (!FACT_TYPES.has(f.type)) return 'invalid';
  if (f.certainty === 'denied') return 'denied';
  if (f.certainty === 'inferred') return 'inferred';
  if (!CERTAINTIES.has(f.certainty || 'stated')) return 'invalid';
  const exp = f.expiresAt == null ? null : parseMs(f.expiresAt);
  if (exp != null && (!(exp > nowMs))) return 'expired'; // expiresAt=null/缺省才长期；NaN 也按失效处理
  if (f.supersededBy) return 'expired'; // 兜底：被新说法/合并/任务取代的旧条目（正常也会带 expiresAt）一律不返回
  if (suppressionBlocked(f, rules, nowMs)) return 'suppressed';
  if (isSensitiveOtherFact(f)) return 'sensitive';
  return '';
}

// 可拿来匹配正文的键：name 恒可；aliases 里「当前叫法且是泛称」的排除（只展示不匹配）。
function matchKeysOf(person) {
  const labels = new Set((Array.isArray(person.labels) ? person.labels : []).map((s) => str(s)).filter(Boolean));
  const seen = new Set();
  const keys = [];
  const push = (raw) => {
    const v = str(raw);
    const n = normText(v);
    if (charLen(n) < 2 || seen.has(n)) return; // 同 R1b：叫法至少 2 个字，防单字误连
    seen.add(n);
    keys.push(n);
  };
  push(person.name);
  for (const a of Array.isArray(person.aliases) ? person.aliases : []) {
    const v = str(a);
    if (!v) continue;
    const uniqueKin = UNIQUE_KIN.has(v) || UNIQUE_KIN.has(kinKey(v));
    if (labels.has(v) && !uniqueKin) continue; // 同事/朋友/客户/医生/同行… 泛称不当匹配键
    push(v);
  }
  return keys;
}

const factOut = (f, atMs) => ({
  factId: str(f.factId),
  text: clip(f.text, RELATION_PROFILE_LIMITS.textChars),
  topic: clip(topicOf(f), RELATION_PROFILE_LIMITS.topicChars),
  at: isoOfMs(atMs),
});

/**
 * 纯函数聚合（无 IO）：facts/persons/suppressionRules 均由调用方按 owner 取好。
 * @param {{facts?: object[], persons?: object[], suppressionRules?: object[], now?: number}} input
 * @returns {{object: string, rule: string, generatedAt: string, people: object[], unlinked: object, counts: object, limits: object}}
 */
export function buildRelationProfile({ facts = [], persons = [], suppressionRules = [], now = Date.now() } = {}) {
  const L = RELATION_PROFILE_LIMITS;
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const allFacts = Array.isArray(facts) ? facts : [];
  const allPersons = Array.isArray(persons) ? persons : [];
  const rules = Array.isArray(suppressionRules) ? suppressionRules : [];

  // 1) 只取 subject=other，并记录排除原因。
  const excluded = { taboo: 0, denied: 0, inferred: 0, expired: 0, suppressed: 0, sensitive: 0, invalid: 0 };
  let otherFacts = 0;
  const eligible = [];
  for (const f of allFacts) {
    if (!f || f.subject !== OTHER) continue;
    otherFacts += 1;
    const why = exclusionOf(f, rules, nowMs);
    if (why) { excluded[why] += 1; continue; }
    eligible.push({ f, atMs: atMsOf(f), index: eligible.length });
  }

  // 2) 图谱人物 → 展示字段 + 匹配键（忽略非法节点；同 key 去重）。
  const groups = [];
  const seenPersons = new Set();
  for (const p of allPersons) {
    if (!p || typeof p !== 'object') continue;
    const rawName = str(p.name);
    if (!rawName) continue;
    const name = clip(rawName, L.nameChars);
    const dedupeKey = normText(rawName);
    if (seenPersons.has(dedupeKey)) continue;
    seenPersons.add(dedupeKey);
    const keys = matchKeysOf(p);
    if (!keys.length) continue;
    const labels = (Array.isArray(p.labels) ? p.labels : []).map((s) => clip(s, L.relationChars)).filter(Boolean);
    const aliases = [];
    const seenAlias = new Set([dedupeKey]);
    for (const a of Array.isArray(p.aliases) ? p.aliases : []) {
      const v = clip(a, L.aliasChars);
      const n = normText(v);
      if (!v || seenAlias.has(n)) continue;
      seenAlias.add(n);
      aliases.push(v);
      if (aliases.length >= L.aliasesPerPerson) break;
    }
    groups.push({
      rawName, name, aliases, labels: labels.slice(0, L.relationsPerPerson), keys, hits: [],
      rawDepth: p.depth, rawStatus: p.status, statusText: clip(p.statusText || '', 20),
    });
  }

  // 3) 正文命中（可多人）；记录 distinct 已归属事实。
  const linked = new Set();
  for (const row of eligible) {
    const t = normText(row.f.text);
    for (const g of groups) {
      if (!g.keys.some((k) => t.includes(k))) continue;
      g.hits.push(row);
      linked.add(row.index);
    }
  }

  // 4) 每组排序（最近在前）→ 截断 → 输出。
  const byRecent = (a, b) => (b.atMs - a.atMs) || (a.index - b.index);
  const built = [];
  let attributedFacts = 0;
  for (const g of groups) {
    if (!g.hits.length) continue; // 只有「有可返回 other 事实」的人才进 people；纯关系名册仍走 /api/tomorrow/relations
    g.hits.sort(byRecent);
    attributedFacts += g.hits.length;
    const latestMs = g.hits[0].atMs;
    const topics = [];
    for (const row of g.hits) {
      const tp = clip(topicOf(row.f), L.topicChars);
      if (tp && !topics.includes(tp)) { topics.push(tp); if (topics.length >= L.topicsPerPerson) break; }
    }
    const shown = g.hits.slice(0, L.factsPerPerson);
    built.push({
      name: g.name,
      aliases: g.aliases,
      relation: g.labels[0] || '',
      relations: g.labels,
      depth: DEPTHS.has(g.rawDepth) ? g.rawDepth : '',
      status: STATUSES.has(g.rawStatus) ? g.rawStatus : 'active',
      statusText: g.statusText,
      count: g.hits.length,
      latestAt: isoOfMs(latestMs),
      topics,
      facts: shown.map((row) => factOut(row.f, row.atMs)),
      omitted: g.hits.length - shown.length,
      _latestMs: latestMs,
    });
  }
  built.sort((a, b) => (b.count - a.count) || (b._latestMs - a._latestMs) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const peopleWithFacts = built.length;
  const peopleOut = built.slice(0, L.people).map(({ _latestMs, ...rest }) => rest);
  const factsShown = peopleOut.reduce((n, p) => n + p.facts.length, 0);

  // 5) 未命中任何图谱人物 = 覆盖缺口（有界明细，便于核账；不臆造人物名）。
  const unlinkedRows = eligible.filter((row) => !linked.has(row.index)).sort(byRecent);
  const unlinkedOut = unlinkedRows.slice(0, L.unlinkedFacts).map((row) => factOut(row.f, row.atMs));

  return {
    object: RELATION_PROFILE_OBJECT,
    rule: '关系人画像（只读）：按关系图谱人物聚合 subject=other 的事实；默认不注入提示词、不进画像。',
    generatedAt: isoOfMs(nowMs),
    people: peopleOut,
    unlinked: { count: unlinkedRows.length, omitted: unlinkedRows.length - unlinkedOut.length, facts: unlinkedOut },
    counts: {
      otherFacts, // 该 owner 的全部 other 事实（含被排除的）
      eligible: eligible.length, // 通过全部过滤、可聚合的 other 事实
      excluded,
      graphPeople: groups.length, // 图谱里可用于匹配的有效人物节点数
      peopleWithFacts: peopleWithFacts, // 有可返回 other 事实的人物数（截断前）
      people: peopleOut.length,
      peopleOmitted: peopleWithFacts - peopleOut.length,
      linkedFacts: linked.size, // 至少归到 1 个人物的 distinct 事实数（多归属只计一次）
      attributedFacts, // 各人物 count 之和（多归属重复计）
      unlinkedFacts: unlinkedRows.length,
      factsShown,
      factsOmitted: attributedFacts - factsShown,
    },
    limits: { ...L },
  };
}

/**
 * 只读入口：owner 从 session 来；事实/关系图/屏蔽规则都按 actor 作用域读取。
 * @param {string} actor
 * @param {{store?: object, relationStore?: object, suppressionStore?: object, suppressionRules?: object[], now?: number}} [deps]
 * @returns {{ok: true} & ReturnType<typeof buildRelationProfile> | {ok: false, code: string, message: string}}
 */
export function relationProfileFor(actor, deps = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'invalid_input', message: 'actor required' };
  const nowMs = typeof deps.now === 'function' ? deps.now() : (Number.isFinite(deps.now) ? deps.now : Date.now());
  try {
    const store = deps.store || createMemoryStore();
    const snap = store.profileSnapshot(actor);
    if (!snap || snap.ok !== true || !snap.state) return { ok: false, code: 'storage_error', message: '关系画像读取失败，请重试' };
    // 双保险：profileSnapshot 已按 actor 过滤；这里再按 actor 过滤一遍，绝不让别的 owner 的事实混进来。
    const facts = (Array.isArray(snap.state.facts) ? snap.state.facts : []).filter((f) => f && f.actor === actor);

    const relationStore = deps.relationStore || createRelationStore();
    const grouped = relationStore.grouped(actor);
    if (!grouped || grouped.ok !== true) return { ok: false, code: 'storage_error', message: '关系图谱读取失败，请重试' };
    const edges = Object.values(grouped.groups || {}).flat();
    const persons = personEntities(edges, actor); // 只含 actor 的「我/actor → 某人」边（suppressed 人物不参与）

    let rules;
    if (deps.suppressionRules !== undefined) {
      rules = Array.isArray(deps.suppressionRules) ? deps.suppressionRules : [];
    } else {
      const rulesStore = deps.suppressionStore || createSuppressionStore();
      const listed = rulesStore.list(actor, { includeRevoked: false });
      rules = Array.isArray(listed && listed.active) ? listed.active : [];
    }

    return { ok: true, ...buildRelationProfile({ facts, persons, suppressionRules: rules, now: nowMs }) };
  } catch {
    return { ok: false, code: 'storage_error', message: '关系画像读取失败，请重试' };
  }
}
