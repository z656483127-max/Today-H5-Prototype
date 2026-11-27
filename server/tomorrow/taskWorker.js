// G10 v2 任务 worker：认领(fencing token) → Receipt(started) → await handler → 完成/失败分类。
// F1 async await；F2 lease_token fencing；F3 接管保留 checkpoint（store 层）；F4 未知结果不自动重试。
import { randomUUID } from 'node:crypto';

export async function runOne(taskStore, handler, { now = Date.now, leaseMs = 60000, workerId = 'w1', maxAttempts = 3, operationId, taskId } = {}) {
  const t = taskStore.tasks.claimQueued({ now: typeof now === 'function' ? now() : now, leaseMs, workerId, taskId });
  if (!t) return { ok: true, claimed: false };
  const attempt = t.attempt || 1;
  const leaseToken = t.lease_token;
  const receiptId = 'rcpt-' + randomUUID();
  const nowMs = () => (typeof now === 'function' ? now() : now);
  taskStore.tasks.receipts.create({ id: receiptId, taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'started', createdAt: new Date().toISOString() });
  let result;
  try {
    result = handler(t);
    if (result && typeof result.then === 'function') result = await result; // F1：支持异步，reject 走 catch
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 200);
    const safeRetry = !!(e && e.safeRetry);
    let next;
    if (safeRetry && attempt < maxAttempts) {
      next = 'queued';
      taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'queued', result: { error: msg, retryable: true }, now: nowMs() });
      taskStore.tasks.receipts.create({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'failed', error: msg, createdAt: new Date().toISOString() });
    } else if (safeRetry) {
      next = 'failed';
      taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'failed', result: { error: msg, exhausted: true }, now: nowMs() });
      taskStore.tasks.receipts.create({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'failed', error: msg, createdAt: new Date().toISOString() });
    } else {
      // F4：结果未知 → 不自动重试，转对账
      next = 'needs_reconciliation';
      const done = taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'needs_reconciliation', result: { error: msg }, now: nowMs() });
      taskStore.tasks.receipts.create({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'unknown', error: msg, createdAt: new Date().toISOString() });
      return { ok: false, claimed: true, taskId: t.id, attempt, status: next, receiptStatus: 'unknown', lostLease: !done.ok, error: msg };
    }
    return { ok: next === 'queued', claimed: true, taskId: t.id, attempt, status: next, receiptStatus: 'failed', error: msg };
  }
  const done = taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'succeeded', result, now: nowMs() });
  if (!done.ok) return { ok: false, claimed: true, taskId: t.id, attempt, error: 'lost_lease', receiptStatus: 'unknown' };
  taskStore.tasks.receipts.create({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'succeeded', resultRef: null, createdAt: new Date().toISOString() });
  return { ok: true, claimed: true, taskId: t.id, attempt, status: 'succeeded', receiptId: receiptId, result };
}

export function heartbeat(taskStore, taskId, { leaseToken, now = Date.now, leaseMs = 60000 } = {}) {
  return taskStore.tasks.heartbeat({ taskId, leaseToken, now: typeof now === 'function' ? now() : now, leaseMs });
}

export function checkpoint(taskStore, taskId, data, { leaseToken, now = Date.now } = {}) {
  return taskStore.tasks.checkpoint({ taskId, leaseToken, data, now: typeof now === 'function' ? now() : now });
}
