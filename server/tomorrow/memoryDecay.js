// B1a #46 遗忘衰减（规则版，纯函数）：弱记忆随时间衰减，taboo 永不衰减。
// decayScore({fact, now})：衰减后强度 ∈ (0,1]；type='taboo' → 恒 1；decay 为空/非正 → 1（不衰减）。
// shouldRefresh({fact, now})：强度低于阈值 → 需要刷新（重新触及以恢复记忆强度）。
// 口径：纯规则演示（非 user_state 推断），阈值与公式在此文件内自解释，不冒充心理学模型。
export const DECAY_THRESHOLD = 0.5;
export const DAY_MS = 86400000;

export function decayScore({ fact, now = Date.now() } = {}) {
  if (!fact) return null;
  if ((fact.type || 'fact') === 'taboo') return 1; // taboo 永不衰减
  const d = Number(fact.decay);
  if (!Number.isFinite(d) || d <= 0) return 1;      // 未设衰减系数 = 不衰减
  const last = Number(fact.lastRefreshedAt);
  if (!Number.isFinite(last)) return 1;
  const days = Math.max(0, (Number(now) - last) / DAY_MS);
  return Math.exp(-d * days);
}

export function shouldRefresh({ fact, now = Date.now() } = {}) {
  const score = decayScore({ fact, now });
  return score !== null && score < DECAY_THRESHOLD;
}
