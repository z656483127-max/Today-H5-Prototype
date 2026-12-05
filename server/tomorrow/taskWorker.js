// G10 v2 任务 worker：认领(fencing token) → Receipt(started) → await handler → 完成/失败分类。
// F1 async await；F2 lease_token fencing；F3 接管保留 checkpoint（store 层）；F4 未知结果不自动重试。
// H1：attempt/event 台账（task_attempts/task_events）+ handler 执行期间 heartbeat 生产循环 + settled/lost_lease 落状态。
import { randomUUID } from 'node:crypto';

export async function runOne(taskStore, handler, { now = Date.now, leaseMs = 60000, workerId = 'w1', maxAttempts = 3, operationId, taskId, heartbeatIntervalMs } = {}) {
  const nowMs = () => (typeof now === 'function' ? now() : now);
  const nowIso = () => new Date(nowMs()).toISOString();
  // ⑤ attempt 闸接线：runOne 的 maxAttempts 透传 claimQueued——attempt 已达上限的行不再认领
  // （taskId 指定 → null 同「不可认领」；FIFO → 跳过封顶行取下一个），与 store 层闸口径一致。
  const t = taskStore.tasks.claimQueued({ now: nowMs(), leaseMs, workerId, taskId, maxAttempts });
  if (!t) return { ok: true, claimed: false };
  const attempt = t.attempt || 1;
  const leaseToken = t.lease_token;
  const receiptId = 'rcpt-' + randomUUID();
  // H1：台账方法可选（json 后端/假 store 不实现时整体降级，不改变既有执行语义）
  const tasks = taskStore.tasks || {};
  const beginAttempt = typeof tasks.beginAttempt === 'function' ? (a) => tasks.beginAttempt(a) : null;
  const appendEvent = typeof tasks.appendEvent === 'function' ? (e) => tasks.appendEvent(e) : null;
  const finishAttempt = typeof tasks.finishAttempt === 'function' ? (f) => tasks.finishAttempt(f) : null;

  const auditWarnings = [];
  const writeReceipt = (receipt) => {
    try {
      const written = tasks.receipts.create(receipt);
      if (written?.ok === false) throw new Error('receipt rejected');
      return true;
    } catch {
      auditWarnings.push('receipt_write_failed');
      return false;
    }
  };
  let attemptId = null;
  if (beginAttempt) {
    try { const a = beginAttempt({ taskId: t.id, attempt, workerId, leaseToken, now: nowIso() }); attemptId = (a && a.attemptId) || null; } catch (e) { attemptId = null; auditWarnings.push('attempt_write_failed'); }
  }
  const ev = (kind, title, detail) => { if (appendEvent && attemptId) { try { const written=appendEvent({ attemptId, kind, title, detail: detail || null, now: nowIso() }); if(written?.ok===false)throw Error('event rejected'); } catch (e) { auditWarnings.push('event_write_failed'); } } };
  const fin = (status, error) => { if (finishAttempt && attemptId) { try { const written=finishAttempt({ attemptId, status, error: error || null, now: nowIso() }); if(written?.ok===false)throw Error('attempt finish rejected'); } catch (e) { auditWarnings.push('attempt_finish_failed'); } } };

  ev('claimed', '认领任务');
  const intentRecorded = writeReceipt({ id: receiptId, taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'started', createdAt: nowIso() });
  if (!intentRecorded) {
    const released = tasks.finishRun({ taskId: t.id, leaseToken, status: 'queued', result: null, now: nowMs() });
    fin(released?.ok ? 'queued' : 'lost_lease', 'receipt_write_failed');
    return { ok: false, claimed: true, taskId: t.id, attempt, status: released?.ok ? 'queued' : 'lost_lease', error: 'receipt_write_failed', auditWarnings };
  }
  ev('started', '开始执行');

  // H1：heartbeat 生产循环——仅 handler 执行期间续租，settle（成功/失败/同步/异步）后清定时器。
  const intervalMs = Number.isFinite(heartbeatIntervalMs) && heartbeatIntervalMs > 0 ? heartbeatIntervalMs : Math.max(5000, Math.floor(leaseMs / 3));
  let hb = null;
  let leaseFailure = null;
  const controller = new AbortController();
  const loseLease = (code) => {
    if (leaseFailure) return;
    leaseFailure = new Error(code);
    controller.abort(leaseFailure);
  };
  const guard = () => {
    if (leaseFailure) throw leaseFailure;
  };
  if (typeof tasks.heartbeat === 'function') {
    hb = setInterval(() => {
      if (leaseFailure) return;
      try {
        const renewed = tasks.heartbeat({ taskId: t.id, leaseToken, now: nowMs(), leaseMs });
        if (!renewed?.ok) loseLease('heartbeat_lost_lease');
      } catch {
        loseLease('heartbeat_unavailable');
      }
    }, intervalMs);
    if (typeof hb.unref === 'function') hb.unref(); // 心跳不得单独阻止进程退出
  }

  let result;
  try {
    result = handler(t, { signal: controller.signal, guard });
    if (result && typeof result.then === 'function') result = await result; // F1：支持异步，reject 走 catch
    guard();
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 200);
    const safeRetry = !leaseFailure && !!(e && e.safeRetry);
    let next;
    let done;
    let receiptStatus = 'failed';
    if (safeRetry && attempt < maxAttempts) {
      next = 'queued';
      done = taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'queued', result: { error: msg, retryable: true }, now: nowMs() });
    } else if (safeRetry) {
      next = 'failed';
      done = taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'failed', result: { error: msg, exhausted: true }, now: nowMs() });
    } else {
      // F4：结果未知 → 不自动重试，转对账
      next = 'needs_reconciliation';
      receiptStatus = 'unknown';
      done = taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'needs_reconciliation', result: { error: msg }, now: nowMs() });
    }
    if (!done?.ok) receiptStatus = 'unknown';
    writeReceipt({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: receiptStatus, error: msg, createdAt: new Date().toISOString() });
    ev('failed', '执行失败', msg);
    if (!done || !done.ok) {
      fin('lost_lease', msg);
      return { ok: false, claimed: true, taskId: t.id, attempt, status: next, receiptStatus, lostLease: true, error: msg, attemptId };
    }
    fin(next, msg);
    if (next === 'needs_reconciliation') {
      return { ok: false, claimed: true, taskId: t.id, attempt, status: next, receiptStatus, lostLease: false, error: msg, attemptId };
    }
    return { ok: next === 'queued', claimed: true, taskId: t.id, attempt, status: next, receiptStatus, error: msg, attemptId };
  } finally {
    if (hb) clearInterval(hb);
  }
  const done = taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'succeeded', result, now: nowMs() });
  if (!done.ok) {
    writeReceipt({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'unknown', error: 'lost_lease', createdAt: nowIso() });
    fin('lost_lease', 'lost_lease');
    ev('failed', '执行失败', 'lost_lease');
    return { ok: false, claimed: true, taskId: t.id, attempt, status: 'lost_lease', error: 'lost_lease', receiptStatus: 'unknown', attemptId };
  }
  fin('succeeded', null);
  ev('finished', '执行完成');
  writeReceipt({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'succeeded', resultRef: null, createdAt: new Date().toISOString() });
  return { ok: true, claimed: true, taskId: t.id, attempt, status: 'succeeded', receiptId: receiptId, result, attemptId, auditWarnings };
}

export function heartbeat(taskStore, taskId, { leaseToken, now = Date.now, leaseMs = 60000 } = {}) {
  return taskStore.tasks.heartbeat({ taskId, leaseToken, now: typeof now === 'function' ? now() : now, leaseMs });
}

export function checkpoint(taskStore, taskId, data, { leaseToken, now = Date.now } = {}) {
  return taskStore.tasks.checkpoint({ taskId, leaseToken, data, now: typeof now === 'function' ? now() : now });
}
