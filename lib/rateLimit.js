// H10 认证限流：单进程内存滑动窗口限流器。
// 语义对齐 OpenFuse 限流思路（任务规格 H10）：窗口内时间戳计数、过期自动清理、
// ok = count < max、retryAfterMs = 最早在窗时间戳 + windowMs - now（未超限时为 0）。
// 单进程演示：多实例/多进程共享限流一致性未证（UNKNOWN）。
// 纯内存 Map，无 IO；now 可注入，便于确定性测试。

export function createRateLimiter({ windowMs = 60000, max = 30, now = Date.now } = {}) {
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new TypeError(`rateLimit: windowMs 必须为正数，收到 ${windowMs}`);
  }
  if (!Number.isInteger(max) || max < 1) {
    throw new TypeError(`rateLimit: max 必须为 >=1 的整数，收到 ${max}`);
  }
  if (typeof now !== 'function') {
    throw new TypeError('rateLimit: now 必须为函数');
  }

  // Map<key, number[]>：key → 该 key 在窗内的时间戳（按 consume 顺序 append）。
  const buckets = new Map();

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
    const live = prune(key, t);
    const count = live.length;
    if (count >= max) {
      // 已超限：只读不记次（幂等，拒绝请求不延长窗口占用）。
      const earliest = live.reduce((a, b) => (a < b ? a : b), live[0]);
      return { ok: false, count, retryAfterMs: Math.max(0, earliest + windowMs - t) };
    }
    live.push(t);
    buckets.set(key, live);
    return { ok: true, count: live.length, retryAfterMs: 0 };
  }

  function reset(key) {
    buckets.delete(key);
  }

  return { check, checkAndConsume, reset };
}
