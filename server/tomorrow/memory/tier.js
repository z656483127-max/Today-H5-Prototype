// 记忆三档分档（纯函数，tier 不落库——按当前事实状态派生，避免陈旧）
// 依据：Claude《记忆三档注入设计》§一/§二/§五（2026-11-30）。
// 档位：'resident' 常驻（整段进 system）| 'index' 索引（一行一条）| 'ondemand' 按需（检索才取）。
// 硬条件（全部满足才常驻）：subject ∈ {self, agent}；certainty ∈ {stated, confirmed}；type=fact 或
//   （taboo 且只取主题名）；未过期；生命周期长期；decayScore ≥ 0.5。
// 红线：denied 永不进任何档；inferred 不得常驻；subject='other' 不得常驻。

import { strengthAt } from '../../store/factRetention.js';
import { DECAY_THRESHOLD } from '../contracts/memoryStrength.js';

// 生命周期判定：一次性/到期失效的不常驻。当前 fact 无显式生命周期字段——
// 用 expiresAt + decay 近似：expiresAt 已过 → 非长期；decay 为 0 → 永不衰减。
function isLongLived(fact) {
  if (fact.expiresAt != null) {
    const t = Date.parse(fact.expiresAt);
    if (Number.isFinite(t) && t <= Date.now()) return false; // 已过期
  }
  return true;
}

// 主体轴缺省：旧数据 → 'self'；确定度缺省：旧数据 → 'stated'（行为不变，见设计 §五）
export function subjectOf(fact) {
  return fact && (fact.subject === 'agent' || fact.subject === 'other' || fact.subject === 'self') ? fact.subject : 'self';
}
export function certaintyOf(fact) {
  return fact && ['stated', 'confirmed', 'inferred', 'denied'].includes(fact.certainty) ? fact.certainty : 'stated';
}

export function tierOf(fact, now = Date.now()) {
  if (!fact) return 'index';
  const cert = certaintyOf(fact);
  const subj = subjectOf(fact);
  if (cert === 'denied') return 'never'; // 永不注入（红线 3）
  if (cert === 'inferred') return 'index'; // 推断不得常驻
  if (subj === 'other') return 'index'; // 他人记忆不得常驻
  if (fact.type === 'taboo') {
    // taboo：只放主题名常驻（内容不注入）；无 theme 的 taboo 不常驻
    return fact.theme ? 'resident' : 'index';
  }
  if (!isLongLived(fact)) return 'index';
  // 遗忘衰减（Claude 审阅 B4：此前注释写了 decayScore ≥ 0.5，代码未执行）：
  // 衰减过弱的弱记忆降级进索引，不再每轮常驻。taboo 恒 1、无衰减系数者恒 1（见 memoryDecay）。
  const score = strengthAt(fact, now);
  if (score !== null && score < DECAY_THRESHOLD) return 'index';
  return 'resident';
}

// 常驻名单（含裁剪优先级）：返回按 §2.2/§2.3 的候选列表（未裁剪，裁剪在 inject 层做）
export function residentOf(facts, now = Date.now()) {
  return (facts || []).filter((f) => tierOf(f, now) === 'resident');
}

// 索引名单：resident 之外、且非 never 的
export function indexOf(facts, now = Date.now()) {
  return (facts || []).filter((f) => {
    const t = tierOf(f, now);
    return t === 'index';
  });
}
