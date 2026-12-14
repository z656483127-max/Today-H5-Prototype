// ⑤ RRF 检索融合（filter-21 #17）：融合层只消费排名（红线兼容）——各分路只贡献 1-based 名次，
// RRF 分数 = Σ wᵢ/(k+rankᵢ)；不消费原始分数、分数不进入任何返回对象。
// 分路：text（FTS5/扫描 IDF 排名）、relation（relationGraph 相关度排名——零依赖，只吃 edges 数据）、
// vector（权重 0 退化：DeepSeek 无 embedding 解法，不引 embedding 依赖，运行时无该分路实现）。
export const RRF_K = 60;
export const RRF_WEIGHTS = Object.freeze({ text: 1, relation: 1, vector: 0 });
// 语义混合召回（2026-12-14 W1）：memory_search 的「词面/FTS 分路 + 向量分路」融合权重。
// 只增不改：既有 RRF_WEIGHTS 保持 vector:0 不动（历史契约测试锁死）；这里只给新的混合分路用，仍然只消费名次。
export const HYBRID_RECALL_WEIGHTS = Object.freeze({ text: 1, vector: 1 });
// 2026-12-14 语义补偿：词面 + 向量 + 概念（同义/上位）三路 RRF；概念权重略低 → 原路优先、概念补位（仍只消费名次）。
export const CONCEPT_RECALL_WEIGHTS = Object.freeze({ text: 1, vector: 1, concept: 0.85 });

export const RELATION_DEPTH_WEIGHTS = Object.freeze({ core: 1, peripheral: 0.5, stranger: 0.25 });

export function rrfScoreOf(weights, ranks) {
  let total = 0;
  for (const [branch, rank] of Object.entries(ranks)) {
    const w = Number(weights && weights[branch]);
    if (!Number.isFinite(w) || w <= 0 || !Number.isSafeInteger(rank) || rank < 1) continue;
    total += w / (RRF_K + rank);
  }
  return total;
}

const norm = value => String(value ?? '').trim().toLowerCase();

// fact 的图节点键：主题/域/主题人物引用（与 retrieve.js 的 topicKeys 同口径）。
export function factNodeKeys(fact) {
  return [fact && fact.theme, fact && fact.domain, fact && fact.subjectRef].filter(v => typeof v === 'string' && v.trim());
}

export function queryMentionsNode(query, node) {
  const n = norm(node);
  return n.length > 0 && norm(query).includes(n);
}

// fact 与图节点的隶属：主题/域/主题人物引用键相等，或（global 事实无主题键时）正文提及节点名
// （与 retrieve.js 的 hitsText 同口径的保守子串匹配，规则版不做语义解析）。
export function factMentionsNode(fact, node) {
  const n = norm(node);
  if (!n) return false;
  if (factNodeKeys(fact).map(norm).includes(n)) return true;
  return norm(fact && fact.text).includes(n);
}

// 关系分路相关度（规则版）：query 提到边的一端、fact 隶属另一端 → 边强度 × 深度权重累加。
export function relationRelevanceOf(fact, query, edges) {
  if (!fact || typeof query !== 'string' || !norm(query)) return 0;
  let score = 0;
  for (const edge of edges || []) {
    const from = norm(edge && edge.from);
    const to = norm(edge && edge.to);
    if (!from || !to || from === to) continue;
    const connects = (queryMentionsNode(query, edge.from) && factMentionsNode(fact, edge.to)) ||
      (queryMentionsNode(query, edge.to) && factMentionsNode(fact, edge.from));
    if (!connects) continue;
    const strength = Number(edge.strength);
    const depthWeight = RELATION_DEPTH_WEIGHTS[edge.depth] ?? 0;
    score += (Number.isFinite(strength) && strength > 0 ? strength : 1) * (depthWeight || 0);
  }
  return Math.round(score * 1000) / 1000;
}

// 关系分路排名：仅相关（score>0）的事实按相关度降序；不相关者不进该分路（RRF 无贡献）。
export function rankByRelation(items, query, edges) {
  const scored = (items || []).map(item => ({ item, score: relationRelevanceOf(item, query, edges) }));
  return scored.filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || (a.item.factId < b.item.factId ? -1 : 1))
    .map(entry => entry.item);
}

// RRF 融合：branches = [{ id, items }]，权重只消费名次（index+1）。返回按 RRF 分降序的数组；
// 同分按分路声明顺序内首见序稳定（text 先于 relation → 平局保持文本排名）。
export function rrfFuse(branches, { weights = RRF_WEIGHTS, k = RRF_K } = {}) {
  const scores = new Map();
  const firstSeen = new Map(); // factId -> item（首见序即保序键）
  for (const branch of branches || []) {
    const items = Array.isArray(branch && branch.items) ? branch.items : [];
    items.forEach((item, index) => {
      const factId = item && item.factId;
      if (!factId || typeof factId !== 'string') return;
      if (!firstSeen.has(factId)) firstSeen.set(factId, item);
      const w = Number(weights && weights[branch.id]);
      if (!Number.isFinite(w) || w <= 0) return; // 权重 0 分路（vector）零贡献
      const rank = index + 1;
      scores.set(factId, (scores.get(factId) || 0) + w / (k + rank));
    });
  }
  return [...firstSeen.keys()].sort((a, b) =>
    ((scores.get(b) || 0) - (scores.get(a) || 0)) || 0).map(id => firstSeen.get(id));
}
