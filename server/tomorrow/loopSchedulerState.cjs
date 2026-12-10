// G1 调度与心跳（2026-12-11）【infrastructure，零 IO】：节拍器运行态跨模块共享。
// custom server 里 startLoopScheduler 写入；/api/health?detail=1 在 Next 路由里读取。
// 两套模块实例在同一进程，globalThis 是唯一共享点（与 kernel/scheduler 的 budgetGate 同范式）。
const KEY = Symbol.for('tomorrow.loopSchedulerState.v1');

function publishSchedulerState(state) {
  try { globalThis[KEY] = state; } catch { /* 只影响可观测，不影响回路 */ }
}

function clearSchedulerState() {
  try { delete globalThis[KEY]; } catch { /* 忽略 */ }
}

function schedulerSnapshot() {
  const state = globalThis[KEY];
  return state && typeof state === 'object'
    ? state
    : { started: false, tickMs: null, updatedAt: null, loops: [] };
}

module.exports = { SCHEDULER_STATE_KEY: KEY, publishSchedulerState, clearSchedulerState, schedulerSnapshot };
