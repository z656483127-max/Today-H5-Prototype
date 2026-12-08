// M12 夜间记忆重建（纯函数，不接定时器）：给定 facts + now，算出夜间重建计划（刷新/压缩/过期）与一行汇总。
// 口径：
//   · refresh  —— 复用 memoryDecay.decayScore({fact, now})，衰减后强度 < DECAY_THRESHOLD(0.5) 的 fact（taboo/无系数/无刷新时间恒 1，不会进）。
//   · expire   —— expiresAt 非空且已过 now（<= now，与 memory.js active 口径 `expiresAt > now` 互补）。
//   · compress —— 同 theme/domain（theme 优先，其次 domain）的 fact 超过 MAX_PER_TOPIC 条时，同组前 3 条保留，第 4 条起进 compress；无 theme/domain 的不参与分组。
// 本文件只做纯计算：不读盘、不写盘、不注册定时器；调度（何时跑、跑完谁执行计划）由调用方负责。
import { decayScore, DECAY_THRESHOLD } from './memoryDecay.js';

// 同一主题（theme/domain）保留条数上限，多出的进 compress。
export const MAX_PER_TOPIC = 3;

export function nightlyRebuildPlan({ facts = [], now = Date.now() } = {}) {
  const list = Array.isArray(facts) ? facts : [];
  const refresh = [];
  const compress = [];
  const expire = [];
  const seenByTopic = new Map(); // 主题 key → 已见条数（保持输入顺序，前 MAX_PER_TOPIC 条保留）

  for (const fact of list) {
    if (!fact || typeof fact.factId !== 'string') continue;

    // 过期：expiresAt 非空且已过 now（<= now 即视为过期，与 store 的 active 判定互补）。
    if (fact.expiresAt != null && Number(fact.expiresAt) <= now) expire.push(fact.factId);

    // 刷新：衰减后强度低于阈值（复用 memoryDecay.decayScore）。
    const score = decayScore({ fact, now });
    if (score !== null && score < DECAY_THRESHOLD) refresh.push(fact.factId);

    // 压缩：同 theme/domain 超 3 条时，多出的进 compress；无主题标记的不参与分组。
    const topic = String(fact.theme || fact.domain || '').trim();
    if (topic) {
      const seen = (seenByTopic.get(topic) || 0) + 1;
      seenByTopic.set(topic, seen);
      if (seen > MAX_PER_TOPIC) compress.push(fact.factId);
    }
  }

  const counts = { refresh: refresh.length, compress: compress.length, expire: expire.length };
  return { refresh, compress, expire, counts };
}

// 把计划翻译成一行汇总（只有数量，不含任何衰减评分数字）。
export function rebuildSummary(plan) {
  const c = (plan && plan.counts) || {};
  const refresh = Number(c.refresh) || 0;
  const compress = Number(c.compress) || 0;
  const expire = Number(c.expire) || 0;
  if (refresh + compress + expire === 0) return '今晚记忆都很稳，没有需要刷新、压缩或清理的条目';
  const parts = [];
  if (refresh) parts.push(`刷新 ${refresh} 条`);
  if (compress) parts.push(`压缩 ${compress} 条`);
  if (expire) parts.push(`清掉 ${expire} 条过期`);
  return '今晚会' + parts.join('、');
}
