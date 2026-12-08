// ② 热度（filter-21 #14 记忆域特办）：检索命中 → 进程内计数 → 批量落盘。
// 红线（读路径纯净）：search 只做内存挂账，绝不实时写盘；落盘只在三个时机：
//   ① 累计命中达到批量阈值（flushAfterHits）或首批挂账超时（flushAfterMs）时由 search 自己触发（fail-soft）；
//   ② 任何写事务提交时搭车合并（写路径本来就写盘，不新增读时写）；
//   ③ 显式 store.flushHeat()（测试/收尾用，与归档巡检同一写事务）。
// 多实例同进程共享注册表（key=filePath）；跨进程由 memory.json 文件锁内 read-modify-write 串行合并。
// FTS digest 只含 factId/version/text/title：热度只影响排序乘数、不影响召回，天然不触发索引重建。
export const HEAT_DEFAULTS = Object.freeze({ flushAfterHits: 64, flushAfterMs: 60_000, boostWeight: 0.25 });

const registries = new Map(); // filePath -> { pending: Map<factId, number>, hits: number, firstAt: number|null }

function registryOf(filePath) {
  let registry = registries.get(filePath);
  if (!registry) {
    registry = { pending: new Map(), hits: 0, firstAt: null };
    registries.set(filePath, registry);
  }
  return registry;
}

// 检索命中挂账：每个命中 fact +1（只计 score>0 的命中者；最近兜底的非命中者不算命中）。
export function recordSearchHits(filePath, factIds, now = Date.now) {
  const registry = registryOf(filePath);
  let added = 0;
  for (const id of factIds) {
    if (typeof id !== 'string' || !id) continue;
    registry.pending.set(id, (registry.pending.get(id) || 0) + 1);
    added += 1;
  }
  if (added > 0) {
    registry.hits += added;
    if (registry.firstAt == null) registry.firstAt = Number(now());
  }
  return { pendingHits: registry.hits, added };
}

export function pendingHeatOf(filePath) {
  return registryOf(filePath).pending;
}

export function clearPendingHeat(filePath) {
  const registry = registries.get(filePath);
  if (registry) {
    registry.pending.clear();
    registry.hits = 0;
    registry.firstAt = null;
  }
}

// 诊断出口（测试/验收用）：当前挂账计数与首批挂账时间。
export function heatRegistryStatus(filePath) {
  const registry = registries.get(filePath);
  if (!registry) return { pending: 0, firstAt: null };
  return { pending: registry.hits, firstAt: registry.firstAt };
}

export function shouldFlushHeat(filePath, { flushAfterHits, flushAfterMs } = HEAT_DEFAULTS, now = Date.now) {
  const registry = registries.get(filePath);
  if (!registry || registry.hits === 0) return false;
  const hits = Number(flushAfterHits);
  if (Number.isFinite(hits) && hits > 0 && registry.hits >= hits) return true;
  const ms = Number(flushAfterMs);
  if (registry.firstAt != null && Number.isFinite(ms) && ms > 0 && Number(now()) - registry.firstAt >= ms) return true;
  return false;
}

// 热度读侧归一：旧数据缺 heat → 0。
export function heatOf(fact) {
  const value = Number(fact && fact.heat);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// 排序乘数（越用越前）：1 + boostWeight·ln(1+heat)；heat=0 → 1（不影响既有排序）。
export function heatFactor(heat, { boostWeight } = HEAT_DEFAULTS) {
  const h = Math.max(0, Number(heat) || 0);
  const weight = Number(boostWeight);
  return 1 + (Number.isFinite(weight) && weight > 0 ? weight : 0) * Math.log1p(h);
}
