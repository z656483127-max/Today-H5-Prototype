// 任务执行 5 态常量与合法流转矩阵（纯常量/纯函数，零副作用——
// json/sqlite 双后端共用，不能 import 有顶层建库副作用的模块）。
export const TASK_EXECUTION_STATUSES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'needs_reconciliation']);

// 用户处置轴（taskDisposition.js 同口径）：pending/done/deferred/cancelled，仅用户写。
// 放在本零副作用模块是为了让 json/sqlite 两后端共用一份枚举做原子写入口的入参校验，避免两处手抄漂移。
export const TASK_DISPOSITIONS = Object.freeze(['pending', 'done', 'deferred', 'cancelled']);

// 到期时间精度轴（dueTime.js dueOf 的 precision 同口径）：day=只有日期 / slot=只有时段 /
// minute=有时刻 / week=周范围（范围词）。由 dueOf 单一口径产出、建任务时随 dueAt 一起落库，
// 任务页据此决定显示「全天/时段/具体时刻/周范围」——09:00 等默认到点只是内部判定，不当用户承诺展示。
export const TASK_DUE_PRECISIONS = Object.freeze(['minute', 'slot', 'day', 'week']);

export function normalizeDuePrecision(value) {
  return typeof value === 'string' && TASK_DUE_PRECISIONS.includes(value) ? value : null;
}

export const TASK_STATUS_TRANSITIONS = Object.freeze({
  queued: Object.freeze(['running', 'failed', 'needs_reconciliation']),
  running: Object.freeze(['queued', 'succeeded', 'failed', 'needs_reconciliation']),
  failed: Object.freeze(['queued']),
  succeeded: Object.freeze(['failed']),
  needs_reconciliation: Object.freeze([]),
});

export function legalTaskStatusTransition(from, to) {
  const allowed = TASK_STATUS_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}
