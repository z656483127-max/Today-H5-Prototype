// G10 任务 worker 编排：认领(租约/CAS) → 执行 handler → 检查点 → 完成/重试耗尽。
// 租约原语在 store 层（sqlite 原子 UPDATE；json 为单进程实现，不作并发原子性声称）。
const ts = (x) => (typeof x === 'function' ? x() : x);

export function runOne(taskStore, handler, { now = Date.now, leaseMs = 60000, workerId = 'w1', maxAttempts = 3 } = {}) {
  const t = taskStore.tasks.claimQueued({ now: ts(now), leaseMs, workerId });
  if (!t) return { ok: true, claimed: false };
  let result;
  try {
    result = handler(t);
  } catch (e) {
    const attempts = t.attempt || 1;
    const next = attempts >= maxAttempts ? 'failed' : 'queued';
    const done = taskStore.tasks.finishRun({ taskId: t.id, workerId, status: next, result: { error: String((e && e.message) || e).slice(0, 200) }, now: ts(now) });
    return { ok: next === 'queued', claimed: true, taskId: t.id, status: next, lostLease: !done.ok, error: String((e && e.message) || e).slice(0, 200) };
  }
  const done = taskStore.tasks.finishRun({ taskId: t.id, workerId, status: 'succeeded', result, now: ts(now) });
  if (!done.ok) return { ok: false, claimed: true, taskId: t.id, error: 'lost_lease' };
  return { ok: true, claimed: true, taskId: t.id, result };
}

export function heartbeat(taskStore, taskId, { workerId, now = Date.now, leaseMs = 60000 } = {}) {
  return taskStore.tasks.heartbeat({ taskId, workerId, now: ts(now), leaseMs });
}

export function checkpoint(taskStore, taskId, data, { workerId, now = Date.now } = {}) {
  return taskStore.tasks.checkpoint({ taskId, workerId, data, now: ts(now) });
}
