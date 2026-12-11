// G10 v2 任务 worker：认领(fencing token) → Receipt(started) → await handler → 完成/失败分类。
// F1 async await；F2 lease_token fencing；F3 接管保留 checkpoint（store 层）；F4 未知结果不自动重试。
// H1：attempt/event 台账（task_attempts/task_events）+ handler 执行期间 heartbeat 生产循环 + settled/lost_lease 落状态。
import { randomUUID } from 'node:crypto';
import { recordAccomplishment } from './memory/accomplishments.js';

// 退避：delay = min(cap, base * 2^(attempt-1))，再套 equal jitter（[d/2, d]）。attempt 为刚失败的那次（从 1 起）。
// random 可注入（测试确定性）；非法入参回落默认值。纯函数，不触 store。
export function computeBackoffMs(attempt, { baseMs = 1000, capMs = 60000, random = Math.random } = {}) {
  const a = Number.isInteger(attempt) && attempt >= 1 ? attempt : 1;
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : 1000;
  const cap = Number.isFinite(capMs) && capMs > 0 ? capMs : 60000;
  const d = Math.min(cap, base * 2 ** Math.min(a - 1, 30));
  const r = Math.min(1, Math.max(0, Number(random()) || 0));
  return Math.round(d / 2 + (d / 2) * r);
}

export async function runOne(taskStore, handler, { now = Date.now, leaseMs = 60000, workerId = 'w1', maxAttempts = 3, operationId, taskId, heartbeatIntervalMs, backoff, actionClass, random = Math.random } = {}) {
  const nowMs = () => (typeof now === 'function' ? now() : now);
  const nowIso = () => new Date(nowMs()).toISOString();
  // ⑤ attempt 闸接线：runOne 的 maxAttempts 透传 claimQueued——attempt 已达上限的行不再认领
  // （taskId 指定 → null 同「不可认领」；FIFO → 跳过封顶行取下一个），与 store 层闸口径一致。
  // 退避开关：显式 backoff 选项优先，否则 TASK_RETRY_BACKOFF=1 开启；默认关（既有立即重排行为逐字节不变）。
  // backoff 可为 true 或 { baseMs, capMs }。
  const backoffOn = backoff !== undefined ? !!backoff : process.env.TASK_RETRY_BACKOFF === '1';
  const backoffCfg = backoff && typeof backoff === 'object' ? backoff : {};
  // 退避闸（仅 taskId 指定时可 peek；FIFO 认领无法在不改 store 的前提下跳过未到期行）：
  // 上次 safeRetry 回落写入 result.retryAt，未到点则不认领（同「不可认领」）。认领本身仍由 claimQueued 原子完成。
  if (backoffOn && taskId && typeof taskStore.tasks.get === 'function') {
    let peek = null;
    try { peek = taskStore.tasks.get(taskId); } catch { peek = null; }
    // sqlite 的 get 返回已解析的 result；json 后端返回原始行（result_json 字符串）——两种形状都读，避免 json 后端退避静默失效。
    let peekResult = peek && peek.result;
    if (!peekResult && peek && typeof peek.result_json === 'string') { try { peekResult = JSON.parse(peek.result_json); } catch { peekResult = null; } }
    const retryAt = peek && peek.status === 'queued' && peekResult && Number(peekResult.retryAt);
    if (Number.isFinite(retryAt) && retryAt > nowMs()) return { ok: true, claimed: false, backoff: true, retryAt };
  }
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
    // 写类动作不自动重试：actionClass==='write' 或异常自带 writeClass/write 标记 → 一律按未知结果走对账（F4 口径，fail-closed）。
    const isWrite = actionClass === 'write' || !!(e && (e.writeClass === true || e.actionClass === 'write'));
    const safeRetry = !leaseFailure && !isWrite && !!(e && e.safeRetry);
    let retryDelayMs = 0;
    let next;
    let done;
    let receiptStatus = 'failed';
    if (safeRetry && attempt < maxAttempts) {
      next = 'queued';
      let retryResult = { error: msg, retryable: true };
      if (backoffOn) {
        retryDelayMs = computeBackoffMs(attempt, { baseMs: backoffCfg.baseMs, capMs: backoffCfg.capMs, random });
        retryResult = { ...retryResult, retryAfterMs: retryDelayMs, retryAt: nowMs() + retryDelayMs };
      }
      done = taskStore.tasks.finishRun({ taskId: t.id, leaseToken, status: 'queued', result: retryResult, now: nowMs() });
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
    return { ok: next === 'queued', claimed: true, taskId: t.id, attempt, status: next, receiptStatus, error: msg, attemptId, ...(retryDelayMs ? { retryAfterMs: retryDelayMs } : {}) };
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
  // U9 它替你办成的事（memory/accomplishments.js）：办成了才记一条 subject='agent'，记忆页【关于我自己】可读。
  // best-effort：记忆写失败/没归属都不影响任务回执（这一段不抛）。
  try {
    const owner = t.owner_id || t.actor || null;
    if (owner) recordAccomplishment(owner, 'task_done', { title: t.name || t.description || t.id });
  } catch { /* 记忆失败不阻断任务 */ }
  writeReceipt({ id: 'rcpt-' + randomUUID(), taskId: t.id, attempt, leaseToken, operationId: operationId || null, status: 'succeeded', resultRef: null, createdAt: new Date().toISOString() });
  return { ok: true, claimed: true, taskId: t.id, attempt, status: 'succeeded', receiptId: receiptId, result, attemptId, auditWarnings };
}

export function heartbeat(taskStore, taskId, { leaseToken, now = Date.now, leaseMs = 60000 } = {}) {
  return taskStore.tasks.heartbeat({ taskId, leaseToken, now: typeof now === 'function' ? now() : now, leaseMs });
}

export function checkpoint(taskStore, taskId, data, { leaseToken, now = Date.now } = {}) {
  return taskStore.tasks.checkpoint({ taskId, leaseToken, data, now: typeof now === 'function' ? now() : now });
}
