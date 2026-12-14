// 18 置信度（filter-21 #18）：在 certainty 四态 + decay 骨架之上补数值合成与归档精华。
// 数值合成 = 四态基线 + 事件增量（搜索=热度计数复用、引用=citations、确认=confirmations），封顶 1；
// 带 decay 的事实随 lastRefreshedAt 距今时间指数衰减到底（0）——跌破归档阈值 → 归档。
// denied 恒 0（是明确否定依据，必须保留，绝不归档）；taboo 恒 1（规则不衰减，同 memoryDecay 口径）。
// 归档精华：archive 行保留 factId/actor/text/title/certainty + 归档时置信度与原因；经 store.archived() 只读。
import { DAY_MS } from '../contracts/memoryStrength.js';

export const CERTAINTY_BASE = Object.freeze({ stated: 0.5, confirmed: 0.9, inferred: 0.3, denied: 0 });
export const CONFIDENCE_WEIGHTS = Object.freeze({ search: 0.02, citation: 0.05, confirmation: 0.1 });
export const CONFIDENCE_FLOOR = 0.2;

const VALID_CERTAINTY = ['stated', 'confirmed', 'inferred', 'denied'];

export function certaintyOfFact(fact) {
  return fact && VALID_CERTAINTY.includes(fact.certainty) ? fact.certainty : 'stated';
}

function rounded(value) {
  return Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000;
}

// 纯合成（读时派生，不落库）：搜索增量复用热度计数（同一检索命中事件、两个读法，不重复记账）。
export function synthesizeConfidence(fact, now = Date.now()) {
  if (!fact || typeof fact !== 'object') return null;
  if ((fact.type || 'fact') === 'taboo') return 1;
  const certainty = certaintyOfFact(fact);
  if (certainty === 'denied') return 0;
  const basis = fact.confidenceBasis && typeof fact.confidenceBasis === 'object' ? fact.confidenceBasis : {};
  const searches = Math.max(0, Number(fact.heat) || 0);
  const citations = Math.max(0, Number(basis.citations) || 0);
  const confirmations = Math.max(0, Number(basis.confirmations) || 0);
  const gained = Math.min(1, CERTAINTY_BASE[certainty]
    + searches * CONFIDENCE_WEIGHTS.search
    + citations * CONFIDENCE_WEIGHTS.citation
    + confirmations * CONFIDENCE_WEIGHTS.confirmation);
  const rate = Number(fact.decay);
  if (!Number.isFinite(rate) || rate <= 0) return rounded(gained); // 无衰减系数 → 不衰减（同 strengthAt 口径）
  const raw = fact.lastRefreshedAt ?? fact.updatedAt ?? fact.createdAt;
  const refreshed = typeof raw === 'number' && Number.isFinite(raw) ? raw : Date.parse(raw);
  if (!Number.isFinite(refreshed)) return rounded(gained);
  const days = Math.max(0, (Number(now) - refreshed) / DAY_MS);
  return rounded(gained * Math.exp(-rate * days));
}

export function isConfidenceDecayed(fact, now = Date.now()) {
  const confidence = synthesizeConfidence(fact, now);
  return confidence !== null && confidence <= CONFIDENCE_FLOOR;
}

// 归档精华行：只留人可读精华 + 归档元数据；事实本体从 facts 移出后由 archive 数组持有。
export function archiveRowOf(fact, now = Date.now()) {
  return {
    factId: fact.factId,
    actor: fact.actor,
    text: fact.text,
    ...(fact.title !== undefined ? { title: fact.title } : {}),
    certainty: certaintyOfFact(fact),
    confidence: synthesizeConfidence(fact, now),
    archivedAt: new Date(now).toISOString(),
    reason: 'confidence_decayed',
  };
}

// 归档判定（sweep 用）：active、非 denied、且置信度衰减到底。
export function shouldArchive(fact, now = Date.now(), active = () => true) {
  if (!fact || typeof fact !== 'object') return false;
  if (certaintyOfFact(fact) === 'denied') return false; // 否定依据必须保留（更正流程依赖）
  if (fact.pinned === true) return false; // 置顶记忆永不归档（用户明确标记重要）
  if (!active(fact)) return false; // 已过期/已归档者不动
  return isConfidenceDecayed(fact, now);
}
