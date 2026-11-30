// 投影深度判定（纯函数，命中即停）——施工任务书 §1.5
// ① 产生了 记忆/关系/任务/日历/禁忌 任一投影，或 T9 ∈ {health,finance,others_privacy}（敏感必深，红线），
//    或 T8 情境适配明确命中 → deep
// ② 情绪词（你亲口说的「好累」）/ 情境切换 / 任意反馈 → mid
// ③ 其余 → shallow（事件 + 全局状态计数）
// 浅档绝不为零影响（零影响 = 独立信道 = 违宪）——由订阅表 state.counters 订阅全部三档保证。
export function depthOf({ hasProjection = false, tags = {}, channel = '' } = {}) {
  if (hasProjection) return 'deep';
  const sens = tags.T9 && tags.T9.value;
  if (sens === 'health' || sens === 'finance' || sens === 'others_privacy') return 'deep';
  const ctx = tags.T8 && tags.T8.value;
  if (Array.isArray(ctx) && ctx.length > 0) return 'deep';
  const intent = tags.T5 && tags.T5.value;
  if (intent === 'mood') return 'mid';
  if (channel === 'feedback') return 'mid';
  return 'shallow';
}
