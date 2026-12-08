// 「这件事还没办完吗」的唯一口径（cc 2026-12-06 全链审计）【shared-contract，纯函数零依赖】。
// 此前只有今天卡片（tckCards）有这套判断，对话出口没有任务视图——新开一个对话问"我明天要做什么"，
// 助手答"看不到你的任务清单"，尽管任务就在任务页。两个出口共用同一判断，避免各说各的。
export const CLOSED_TASK = new Set(['done', 'completed', 'cancelled', 'canceled', 'archived', 'closed']);

/** task 形状：{ status, taskType, disposition?, completedAt? }（存储行或卡片事实 meta 均可）。 */
export function isOpenTask(task) {
  if (!task || typeof task !== 'object') return false;
  const st = String(task.status || '').toLowerCase();
  if (CLOSED_TASK.has(st) || task.completedAt || task.disposition === 'done' || task.disposition === 'cancelled') return false; // 兜底：处置轴 cancelled 也算闭合（正常取消会同时把执行轴落 canceled，这里防只写了处置轴的旧行）
  // 后台作业（非 plan 类）跑完 = 事已办完；plan 类 succeeded 只是"草案已建成待办"，仍是要办的事
  if (task.taskType && task.taskType !== 'plan' && (st === 'succeeded' || st === 'failed')) return false;
  return true;
}

/** 未完成任务排序：有截止的按截止先后在前，无截止的按新近在后。 */
export function sortOpenTasks(tasks) {
  const due = (t) => (Number.isFinite(Number(t?.dueAt)) && t.dueAt ? Number(t.dueAt) : Infinity);
  const born = (t) => Date.parse(t?.createdAt || '') || 0;
  return [...tasks].sort((a, b) => due(a) - due(b) || born(b) - born(a));
}
