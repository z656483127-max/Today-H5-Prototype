// 任务执行 5 态常量与合法流转矩阵（纯常量/纯函数，零副作用——
// json/sqlite 双后端共用，不能 import 有顶层建库副作用的模块）。
export const TASK_EXECUTION_STATUSES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'needs_reconciliation']);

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
