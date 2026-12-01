// H10 认证限流：单进程内存滑动窗口限流器。
// 语义对齐 OpenFuse 限流思路（任务规格 H10）：窗口内时间戳计数、过期自动清理、
// ok = count < max、retryAfterMs = 最早在窗时间戳 + windowMs - now（未超限时为 0）。
// 单进程演示：多实例/多进程共享限流一致性未证（UNKNOWN）。
// 纯内存 Map，无 IO；now 可注入，便于确定性测试。

// B2：桶 Map 增加周期性清扫（闲置 >10min 删除）+ 桶总数上限（超限删最旧）。
// 清扫为惰性周期触发（check/consume 时距上次清扫 ≥ sweepIntervalMs 才执行），不引入定时器；
// now 可注入，测试可直接推进 now 后调用 sweep() 观察回收。
const DEFAULT_SWEEP_INTERVAL_MS = 60 * 1000;
const DEFAULT_IDLE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_BUCKETS = 1000;

export function createRateLimiter({
  windowMs = 60000,
  max = 30,
  now = Date.now,
  sweepIntervalMs = DEFAULT_SWEEP_INTERVAL_MS,
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  maxBuckets = DEFAULT_MAX_BUCKETS,
} = {}) {
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new TypeError(`rateLimit: windowMs 必须为正数，收到 ${windowMs}`);
  }
  if (!Number.isInteger(max) || max < 1) {
    throw new TypeError(`rateLimit: max 必须为 >=1 的整数，收到 ${max}`);
  }
  if (typeof now !== 'function') {
    throw new TypeError('rateLimit: now 必须为函数');
  }
  if (!Number.isFinite(sweepIntervalMs) || sweepIntervalMs <= 0) {
    throw new TypeError(`rateLimit: sweepIntervalMs 必须为正数，收到 ${sweepIntervalMs}`);
  }
  if (!Number.isFinite(idleTtlMs) || idleTtlMs <= 0) {
    throw new TypeError(`rateLimit: idleTtlMs 必须为正数，收到 ${idleTtlMs}`);
  }
  if (!Number.isInteger(maxBuckets) || maxBuckets < 1) {
    throw new TypeError(`rateLimit: maxBuckets 必须为 >=1 的整数，收到 ${maxBuckets}`);
  }

  // Map<key, number[]>：key → 该 key 在窗内的时间戳（按 consume 顺序 append）。
  const buckets = new Map();
  let lastSweepAt = now();

  // 清理窗口外过期时间戳，返回窗口 (now - windowMs, now] 内的时间戳数组。
  // 半开区间：恰好 now - windowMs 的记录视为过期。
  function prune(key, t) {
    const arr = buckets.get(key);
    if (!arr || arr.length === 0) return [];
    const cutoff = t - windowMs;
    let i = 0;
    while (i < arr.length && arr[i] <= cutoff) i += 1;
    const live = i > 0 ? arr.slice(i) : arr;
    if (live.length === 0) buckets.delete(key);
    else buckets.set(key, live);
    return live;
  }

  function check(key) {
    const t = now();
    maybeSweep(t);
    const live = prune(key, t);
    const count = live.length;
    const ok = count < max;
    let retryAfterMs = 0;
    if (!ok) {
      const earliest = live.reduce((a, b) => (a < b ? a : b), live[0]);
      retryAfterMs = Math.max(0, earliest + windowMs - t);
    }
    return { ok, count, retryAfterMs };
  }

  function checkAndConsume(key) {
    const t = now();
    maybeSweep(t);
    const live = prune(key, t);
    const count = live.length;
    if (count >= max) {
      // 已超限：只读不记次（幂等，拒绝请求不延长窗口占用）。
      const earliest = live.reduce((a, b) => (a < b ? a : b), live[0]);
      return { ok: false, count, retryAfterMs: Math.max(0, earliest + windowMs - t) };
    }
    live.push(t);
    buckets.set(key, live);
    if (buckets.size > maxBuckets) sweep(t);
    return { ok: true, count: live.length, retryAfterMs: 0 };
  }

  function reset(key) {
    buckets.delete(key);
  }

  // 清扫：①删闲置 > idleTtlMs 的桶（含非空时间戳桶）②桶数超 maxBuckets 时删最旧（按最后活跃时间升序）。
  function sweep(t = now()) {
    let removedIdle = 0;
    for (const [key, arr] of buckets) {
      const last = arr.length ? arr[arr.length - 1] : 0;
      if (!arr.length || t - last > idleTtlMs) {
        buckets.delete(key);
        removedIdle += 1;
      }
    }
    let removedOverflow = 0;
    if (buckets.size > maxBuckets) {
      const oldest = [...buckets.entries()]
        .map(([key, arr]) => [key, arr.length ? arr[arr.length - 1] : 0])
        .sort((a, b) => a[1] - b[1]);
      const remove = buckets.size - maxBuckets;
      for (let i = 0; i < remove; i += 1) {
        buckets.delete(oldest[i][0]);
        removedOverflow += 1;
      }
    }
    lastSweepAt = t;
    return { buckets: buckets.size, removedIdle, removedOverflow };
  }

  function maybeSweep(t) {
    if (t - lastSweepAt >= sweepIntervalMs) sweep(t);
  }

  function stats() {
    return { buckets: buckets.size, lastSweepAt, windowMs, max, sweepIntervalMs, idleTtlMs, maxBuckets };
  }

  // 老实例面保持不变（check/checkAndConsume/reset）；清扫/统计通过模块级 helper 暴露（WeakMap 内部状态）。
  const api = { check, checkAndConsume, reset };
  LIMITER_STATE.set(api, { sweep, stats });
  return api;
}

const LIMITER_STATE = new WeakMap();

/** 主动清扫一个 limiter（测试可传注入的 now）；返回 {buckets, removedIdle, removedOverflow}。 */
export function sweepRateLimiter(limiter, t = Date.now()) {
  const st = LIMITER_STATE.get(limiter);
  if (!st) throw new TypeError('rateLimit: 非本模块创建的 limiter');
  return st.sweep(typeof t === 'function' ? t() : t);
}

/** 读取 limiter 桶统计（不触发清扫）。 */
export function rateLimiterStats(limiter) {
  const st = LIMITER_STATE.get(limiter);
  if (!st) throw new TypeError('rateLimit: 非本模块创建的 limiter');
  return st.stats();
}

// ============ H10 接线 helper ============
// 本批只提供纯函数 + 用例，不接任何路由（接线由主 agent 统一完成）。
// 目标：把「每 actor 每端点」的限流键/实例/HTTP 拒绝形态收敛为可测纯函数。
// 语义：不同 actor 互不影响；同一 actor 的不同端点互不影响；端点可单独覆盖 max；未覆盖端点用默认 max。
// 边界：仍是单进程内存实现（多实例/多进程一致性 UNKNOWN，与 createRateLimiter 同边界）。

export const MAX_RATE_LIMIT_TOKEN_LENGTH = 512;

function assertToken(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`rateLimit: ${label} 必须为非空字符串`);
  if (value.length > MAX_RATE_LIMIT_TOKEN_LENGTH) throw new TypeError(`rateLimit: ${label} 长度超过 ${MAX_RATE_LIMIT_TOKEN_LENGTH}`);
  return value;
}

// 复合键：JSON 数组序列化，避免 (a|b) 与 (a) / (b) 之类分隔符碰撞。
export function actorEndpointKey(actor, endpoint) {
  assertToken(actor, 'actor');
  assertToken(endpoint, 'endpoint');
  return JSON.stringify([actor, endpoint]);
}

function normalizeEndpointMax(endpointMax) {
  if (typeof endpointMax !== 'object' || endpointMax === null || Array.isArray(endpointMax)) {
    throw new TypeError('rateLimit: endpointMax 必须为 { endpoint: max } 对象');
  }
  const out = {};
  for (const [endpoint, max] of Object.entries(endpointMax)) {
    assertToken(endpoint, 'endpointMax.endpoint');
    if (!Number.isInteger(max) || max < 1) {
      throw new TypeError(`rateLimit: endpointMax["${endpoint}"] 必须为 >=1 的整数，收到 ${max}`);
    }
    out[endpoint] = max;
  }
  return out;
}

export function createActorEndpointLimiter({
  windowMs = 60000,
  max = 30,
  now = Date.now,
  endpointMax = {},
  sweepIntervalMs = DEFAULT_SWEEP_INTERVAL_MS,
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  maxBuckets = DEFAULT_MAX_BUCKETS,
} = {}) {
  const overrides = normalizeEndpointMax(endpointMax);
  // 复用 createRateLimiter 的配置校验与滑动窗口语义；默认端点共用同一实例（均为 actor 级 key）。
  const defaultLimiter = createRateLimiter({ windowMs, max, now, sweepIntervalMs, idleTtlMs, maxBuckets });
  const overrideLimiters = new Map();

  function isOverridden(endpoint) {
    return Object.prototype.hasOwnProperty.call(overrides, endpoint);
  }
  function limiterOf(endpoint) {
    if (!isOverridden(endpoint)) return defaultLimiter;
    let limiter = overrideLimiters.get(endpoint);
    if (!limiter) {
      limiter = createRateLimiter({ windowMs, max: overrides[endpoint], now, sweepIntervalMs, idleTtlMs, maxBuckets });
      overrideLimiters.set(endpoint, limiter);
    }
    return limiter;
  }

  function allLimiters() {
    return [defaultLimiter, ...overrideLimiters.values()];
  }

  return {
    key: actorEndpointKey,
    // 只读检查（不记次）。桶键一律用 actor×端点的复合键，保证不同端点/actor 互不干扰。
    check(actor, endpoint) {
      const key = actorEndpointKey(actor, endpoint);
      return limiterOf(endpoint).check(key);
    },
    // 检查并记次（路由接线用）
    consume(actor, endpoint) {
      const key = actorEndpointKey(actor, endpoint);
      return limiterOf(endpoint).checkAndConsume(key);
    },
    reset(actor, endpoint) {
      const key = actorEndpointKey(actor, endpoint);
      limiterOf(endpoint).reset(key);
    },
    // 清扫所有桶（默认端点 + 已创建的覆盖端点）；测试可直接传 now 推进时间。
    sweep(t = now()) {
      const parts = allLimiters().map((l) => sweepRateLimiter(l, t));
      return {
        limiters: parts.length,
        buckets: parts.reduce((n, p) => n + p.buckets, 0),
        removedIdle: parts.reduce((n, p) => n + p.removedIdle, 0),
        removedOverflow: parts.reduce((n, p) => n + p.removedOverflow, 0),
      };
    },
    stats() {
      const parts = allLimiters().map((l) => rateLimiterStats(l));
      return {
        limiters: parts.length,
        buckets: parts.reduce((n, p) => n + p.buckets, 0),
        sweepIntervalMs,
        idleTtlMs,
        maxBuckets,
      };
    },
    // 某端点实际生效的 max（未覆盖时返回默认 max）
    maxOf(endpoint) {
      assertToken(endpoint, 'endpoint');
      return isOverridden(endpoint) ? overrides[endpoint] : max;
    },
  };
}

// 把限流结果转成路由可直接返回的 HTTP 拒绝形态（纯函数；不接路由，不产生副作用）。
// 允许时返回 null；被限流时返回 { status:429, headers, body }。
export function rateLimitRejection(result) {
  if (!result || result.ok !== false) return null;
  const retryAfterMs = Number.isFinite(result.retryAfterMs) ? Math.max(0, result.retryAfterMs) : 0;
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return {
    status: 429,
    headers: { 'Retry-After': String(retryAfterSeconds) },
    body: {
      object: 'error',
      code: 'rate.limited',
      message: '请求过于频繁，请稍后再试',
      retryAfterMs,
      retryAfterSeconds,
    },
  };
}
