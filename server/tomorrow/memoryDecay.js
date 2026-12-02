// B1a #46 遗忘衰减（规则版，纯函数）：弱记忆随时间衰减，taboo 永不衰减。
// decayScore({fact, now})：衰减后强度 ∈ (0,1]；type='taboo' → 恒 1；decay 为空/非正 → 1（不衰减）。
// shouldRefresh({fact, now})：强度低于阈值 → 需要刷新（重新触及以恢复记忆强度）。
// 口径：纯规则演示（非 user_state 推断），阈值与存储字段的读时投影共用同一口径，不冒充心理学模型。
import { strengthAt } from '../store/factRetention.js';
import { DECAY_THRESHOLD } from './contracts/memoryStrength.js';
export { DECAY_THRESHOLD, DAY_MS } from './contracts/memoryStrength.js';

export function decayScore({ fact, now = Date.now() } = {}) {
  return strengthAt(fact, now);
}

export function shouldRefresh({ fact, now = Date.now() } = {}) {
  const score = strengthAt(fact, now);
  return score !== null && score < DECAY_THRESHOLD;
}
