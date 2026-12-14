// 聊天工具循环观测（2026-12-14 第三轮 P0-A，shared-contract，纯内存、只增、无 IO）。
// 目标：loop.warn / loop.hard_stop 计数进 health?detail=1（只读增量）与日志，便于验证真机 0 hard_stop 与降级命中。
// 仅进程内累计（重启清零）；不落用户数据、不含 query/参数原文，只有 reason 计数。
const MAX_REASONS = 32;

function fresh() {
  return { warns: {}, hardStops: {}, fallbacks: {}, warnTotal: 0, hardStopTotal: 0, lastAt: null };
}

let state = fresh();

function bump(bucket, key) {
  const map = state[bucket];
  const name = String(key || 'unknown').slice(0, 40);
  if (!(name in map) && Object.keys(map).length >= MAX_REASONS) return;
  map[name] = (Number(map[name]) || 0) + 1;
}

export function recordLoopWarn(reason) {
  state.warnTotal += 1;
  bump('warns', reason);
  state.lastAt = new Date().toISOString();
}

export function recordLoopHardStop(reason, fallback = 'unknown') {
  state.hardStopTotal += 1;
  bump('hardStops', reason);
  bump('fallbacks', fallback);
  state.lastAt = new Date().toISOString();
}

export function loopMetricsSnapshot() {
  return {
    warnTotal: state.warnTotal,
    hardStopTotal: state.hardStopTotal,
    warns: { ...state.warns },
    hardStops: { ...state.hardStops },
    fallbacks: { ...state.fallbacks },
    lastAt: state.lastAt,
  };
}

export function resetLoopMetrics() {
  state = fresh();
}

export default { recordLoopWarn, recordLoopHardStop, loopMetricsSnapshot, resetLoopMetrics };
