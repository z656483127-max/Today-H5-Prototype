// 运行事件缓冲（E1 断线续传，2026-12-11）【infrastructure，进程内，挂 globalThis 跨 bundle 共享】。
// 我方原状：聊天 SSE 把 req.signal 并进生成信号——手机切后台 / 断网，这一轮直接被取消，回来只剩「传输中断」。
// Today 依据：设备协议有 resume（DeviceResumePayload），单次回复最长等 30 分钟。
// 做法（开关 TOMORROW_CHAT_DETACH=1 才用）：生成与 HTTP 请求解绑；每个事件按序号存进本缓冲；
//   断线后客户端带「最后收到的序号」来续，先补发缺的，再接着实时推；「停止生成」走显式取消。
// 边界：只在本进程内存里（进程重启这一轮本来也会中断）；结束后保留 TTL 供晚到的续传；总量与单轮事件数有上限。
const KEY = Symbol.for('tomorrow.runBuffer');
export const RUN_TTL_MS = 10 * 60 * 1000;
export const MAX_RUNS = 500;
export const MAX_EVENTS = 5000;
export const TERMINAL_EVENTS = Object.freeze(['turn.completed', 'turn.failed', 'turn.cancelled']);

function state() {
  if (!globalThis[KEY]) globalThis[KEY] = { runs: new Map() };
  return globalThis[KEY];
}
const keyOf = (actor, runId) => String(actor) + '\u0000' + String(runId);

function sweep(now = Date.now()) {
  const { runs } = state();
  for (const [k, r] of runs) if (r.closedAt && now - r.closedAt > RUN_TTL_MS) runs.delete(k);
  if (runs.size > MAX_RUNS) {
    const closed = [...runs.entries()].filter(([, r]) => r.closedAt).sort((a, b) => a[1].closedAt - b[1].closedAt);
    for (const [k] of closed.slice(0, runs.size - MAX_RUNS)) runs.delete(k);
  }
}

/** 开一轮：返回 { push(event,data)->seq, close(), cancelled() } */
export function openRun({ actor, runId, abort = null, now = Date.now() } = {}) {
  sweep(now);
  const run = { actor, runId, events: [], seq: 0, dropped: 0, subs: new Set(), closedAt: null, abort, cancelled: false, startedAt: now };
  state().runs.set(keyOf(actor, runId), run);
  return {
    push(event, data) {
      run.seq += 1;
      const frame = { seq: run.seq, event, data };
      run.events.push(frame);
      if (run.events.length > MAX_EVENTS) { run.events.shift(); run.dropped += 1; }
      for (const fn of run.subs) { try { fn(frame); } catch { /* 订阅方断开不影响生成 */ } }
      return run.seq;
    },
    close() {
      run.closedAt = Date.now();
      for (const fn of run.subs) { try { fn(null); } catch { /* ignore */ } }
      run.subs.clear();
    },
    cancelled: () => run.cancelled,
  };
}

export function getRun(actor, runId) { return state().runs.get(keyOf(actor, runId)) || null; }

/**
 * 续传：先同步给出 after 之后已缓冲的帧，再订阅后续帧（onFrame(null) 表示结束）。
 * 返回 { ok, backlog, unsubscribe, done } 或 { ok:false, code }。
 */
export function resumeRun(actor, runId, after = 0, onFrame = () => {}) {
  const run = getRun(actor, runId);
  if (!run) return { ok: false, code: 'run.not_found' };
  const from = Number.isFinite(Number(after)) ? Number(after) : 0;
  const oldest = run.events.length ? run.events[0].seq : run.seq + 1;
  if (run.dropped && from + 1 < oldest) return { ok: false, code: 'run.gone' }; // 要的那段已经被挤掉了
  const backlog = run.events.filter((f) => f.seq > from);
  if (run.closedAt) return { ok: true, backlog, done: true, unsubscribe: () => {} };
  run.subs.add(onFrame);
  return { ok: true, backlog, done: false, unsubscribe: () => run.subs.delete(onFrame) };
}

/** 显式停止（「停止生成」按钮）：只有本人能停 */
export function cancelRun(actor, runId) {
  const run = getRun(actor, runId);
  if (!run) return { ok: false, code: 'run.not_found' };
  if (run.closedAt) return { ok: true, already: true };
  run.cancelled = true;
  try { if (run.abort) run.abort.abort(); } catch { /* ignore */ }
  return { ok: true };
}

export function detachEnabled(env = process.env) { return env.TOMORROW_CHAT_DETACH === '1'; }

export function sseFrame(frame) {
  return 'id: ' + frame.seq + '\nevent: ' + frame.event + '\ndata: ' + JSON.stringify(frame.data) + '\n\n';
}

/** 测试用 */
export function __resetRunBuffer() { state().runs.clear(); }
