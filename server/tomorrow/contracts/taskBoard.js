// P0 任务系统（2026-12-12）：项目/父子任务/优先级/标签/依赖/看板的纯领域契约。
// 只做规范化与判定（无 I/O、无 import）；L3 store 与 L4 application 共用同一口径，
// 避免「接口校验一套、落库一套」两处漂移。依赖环/父子环检测也在这里，保持可单测。
export const TASK_PRIORITIES = Object.freeze(['high', 'med', 'low']);
export const PRIORITY_LABELS = Object.freeze({ high: '高', med: '中', low: '低' });
export const PRIORITY_RANK = Object.freeze({ high: 0, med: 1, low: 2 });
export const BOARD_STATUSES = Object.freeze(['todo', 'in_progress', 'done']);
export const BOARD_COLUMNS = Object.freeze([
  Object.freeze({ key: 'todo', title: '待办' }),
  Object.freeze({ key: 'in_progress', title: '进行中' }),
  Object.freeze({ key: 'done', title: '已完成' }),
]);
export const PROJECT_STATUSES = Object.freeze(['active', 'archived']);
export const DEFAULT_PROJECT_COLOR = '#5B8DEF';
export const MAX_PROJECT_NAME = 60;
export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 20;
export const MAX_DEPENDS_ON = 50;
export const MAX_TASK_ID_LENGTH = 150;

const PROJECT_COLOR = /^#[0-9A-Fa-f]{6}$/;

export function normalizePriority(value) {
  return typeof value === 'string' && TASK_PRIORITIES.includes(value) ? value : null;
}

export function priorityRank(value) {
  const key = normalizePriority(value);
  return key === null ? TASK_PRIORITIES.length : PRIORITY_RANK[key];
}

// 标签：数组内去空白、去重（大小写不敏感，保留首次写法）、限长限个数。空数组合法（= 清空）。
export function normalizeTags(value) {
  if (value === undefined) return { ok: true, tags: undefined };
  if (!Array.isArray(value)) return { ok: false, reason: 'tags 必须是字符串数组' };
  const tags = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') return { ok: false, reason: 'tags 必须是字符串数组' };
    const tag = raw.trim();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) return { ok: false, reason: '单个标签不能超过 ' + MAX_TAG_LENGTH + ' 字' };
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tags.length > MAX_TAGS) return { ok: false, reason: '标签最多 ' + MAX_TAGS + ' 个' };
  return { ok: true, tags };
}

// 依赖：数组内去空白、去重；空数组合法（= 清空依赖）。目标是否存在/是否成环由应用层或事务内校验。
export function normalizeDependsOn(value) {
  if (value === undefined) return { ok: true, dependsOn: undefined };
  if (!Array.isArray(value)) return { ok: false, reason: 'dependsOn 必须是任务 id 数组' };
  const dependsOn = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') return { ok: false, reason: 'dependsOn 必须是任务 id 数组' };
    const id = raw.trim();
    if (!id) continue;
    if (id.length > MAX_TASK_ID_LENGTH) return { ok: false, reason: '依赖任务 id 过长' };
    if (seen.has(id)) continue;
    seen.add(id);
    dependsOn.push(id);
  }
  if (dependsOn.length > MAX_DEPENDS_ON) return { ok: false, reason: '依赖最多 ' + MAX_DEPENDS_ON + ' 个' };
  return { ok: true, dependsOn };
}

export function normalizeParentId(value) {
  if (value === undefined) return { ok: true, parentId: undefined };
  if (value === null) return { ok: true, parentId: null };
  if (typeof value !== 'string') return { ok: false, reason: 'parentId 必须是任务 id 或 null' };
  const id = value.trim();
  if (!id) return { ok: true, parentId: null };
  if (id.length > MAX_TASK_ID_LENGTH) return { ok: false, reason: '父任务 id 过长' };
  return { ok: true, parentId: id };
}

export function normalizeProjectId(value) {
  if (value === undefined) return { ok: true, projectId: undefined };
  if (value === null) return { ok: true, projectId: null };
  if (typeof value !== 'string') return { ok: false, reason: 'projectId 必须是项目 id 或 null' };
  const id = value.trim();
  if (!id) return { ok: true, projectId: null };
  if (id.length > 64) return { ok: false, reason: '项目 id 过长' };
  return { ok: true, projectId: id };
}

export function normalizeProjectName(value) {
  if (typeof value !== 'string') return { ok: false, reason: '项目名必须是字符串' };
  const name = value.trim();
  if (!name) return { ok: false, reason: '项目名不能为空' };
  if (name.length > MAX_PROJECT_NAME) return { ok: false, reason: '项目名不能超过 ' + MAX_PROJECT_NAME + ' 字' };
  return { ok: true, name };
}

export function normalizeProjectColor(value) {
  if (value === undefined) return { ok: true, color: undefined };
  if (typeof value !== 'string' || !PROJECT_COLOR.test(value)) return { ok: false, reason: '颜色必须是 #RRGGBB' };
  return { ok: true, color: value.toUpperCase() };
}

export function normalizeProjectStatus(value) {
  return typeof value === 'string' && PROJECT_STATUSES.includes(value) ? value : null;
}

// 看板列口径：用户处置轴 done 永远进「已完成」（兼容旧任务没有 board_status）；
// 其余按 board_status 归列，未知值回落到待办，不丢任务。
export function boardColumnOf(task) {
  if (!task) return 'todo';
  if (task.disposition === 'done') return 'done';
  if (task.boardStatus === 'in_progress') return 'in_progress';
  if (task.boardStatus === 'done') return 'done';
  return 'todo';
}

// 列内排序：优先级（高→中→低→未设）→ boardOrder（拖拽顺序）→ createdAt（旧的在前）→ id。
export function compareBoardTasks(a, b) {
  const byPriority = priorityRank(a && a.priority) - priorityRank(b && b.priority);
  if (byPriority !== 0) return byPriority;
  const ao = Number.isFinite(a && a.boardOrder) ? a.boardOrder : 0;
  const bo = Number.isFinite(b && b.boardOrder) ? b.boardOrder : 0;
  if (ao !== bo) return ao - bo;
  const at = Date.parse((a && a.createdAt) || '') || 0;
  const bt = Date.parse((b && b.createdAt) || '') || 0;
  if (at !== bt) return at - bt;
  return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
}

export function orderBoardTasks(tasks) {
  return (Array.isArray(tasks) ? tasks : []).slice().sort(compareBoardTasks);
}

// 有向图找环：edgesOf(id) 返回该任务当前的依赖 id 列表。命中环返回路径（首尾同 id），否则 null。
// 只搜查从 startId 可达的部分：既有历史脏数据若与本次更新无关，不拿它阻断本次写入。
export function findCycle(startId, edgesOf) {
  const seen = new Set([startId]);
  const walk = (id, path) => {
    let edges = [];
    try { edges = edgesOf(id) || []; } catch { edges = []; }
    for (const next of edges) {
      if (next === startId) return path.concat(next);
      if (path.includes(next)) return path.concat(next);
      if (seen.has(next)) continue;
      seen.add(next);
      const found = walk(next, path.concat(next));
      if (found) return found;
    }
    return null;
  };
  return walk(startId, [startId]);
}

// 依赖环：proposed 是本次要写入的依赖；其余任务用 map 里的现状。
export function dependencyCycle(taskId, proposedDependsOn, tasksById) {
  const proposed = Array.isArray(proposedDependsOn) ? proposedDependsOn : [];
  const edgesOf = (id) => {
    if (id === taskId) return proposed;
    const task = tasksById && typeof tasksById.get === 'function' ? tasksById.get(id) : tasksById && tasksById[id];
    const deps = task && Array.isArray(task.dependsOn) ? task.dependsOn : [];
    return deps;
  };
  return findCycle(taskId, edgesOf);
}

// 父子环：从提议父任务沿 parentId 向上走，走到 taskId 即成环（A 的父是 A 自己也算）。
export function parentCycle(taskId, parentId, tasksById) {
  if (!parentId) return null;
  const parentOf = (id) => {
    const task = tasksById && typeof tasksById.get === 'function' ? tasksById.get(id) : tasksById && tasksById[id];
    return task && typeof task.parentId === 'string' && task.parentId ? task.parentId : null;
  };
  if (parentId === taskId) return [taskId, taskId];
  const path = [taskId, parentId];
  let cursor = parentId;
  for (let guard = 0; cursor && guard < 1000; guard += 1) {
    const next = parentOf(cursor);
    if (!next) return null;
    if (next === taskId) return path.concat(next);
    if (path.includes(next)) return path.concat(next); // 既有坏环里挂新节点：同样拒绝
    path.push(next);
    cursor = next;
  }
  return null;
}
