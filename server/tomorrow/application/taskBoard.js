// L4 任务组织与看板应用服务（P0 任务系统，2026-12-12）：
// 校验 → 调用 L3 taskGraphStore 的事务内写；环检测/存在性失败映射成稳定的 HTTP 语义。
// 不直接碰 SQLite，也不理解前端；路由（L5）只做鉴权与 JSON 编解码。
import { storeBackend } from '../../store/index.js';
import { errorBody } from '../errorEnvelope.js';
import {
  BOARD_COLUMNS,
  boardColumnOf,
  normalizeDependsOn,
  normalizeParentId,
  normalizePriority,
  normalizeProjectId,
  normalizeTags,
  orderBoardTasks,
} from '../contracts/taskBoard.js';
import { boardTasks, setBoardStatus, updateTaskOrganization as writeOrganization } from '../projects/taskGraphStore.js';
import { getProject, listProjects } from '../projects/projectStore.js';

export const TASK_BOARD_ENV = 'TOMORROW_TASK_BOARD';

// 开关默认开（对齐 Today 的项目/看板是 P0 主线能力）；=0 时端点显式 404，前端回落到纯列表。
export function taskBoardEnabled(env = process.env) {
  return String(env && env[TASK_BOARD_ENV] !== undefined ? env[TASK_BOARD_ENV] : '1') !== '0';
}

function disabled() {
  return { status: 404, body: errorBody('demo.feature_disabled', '任务看板未开启（' + TASK_BOARD_ENV + '=0）') };
}

function storageUnavailable() {
  return { status: 503, body: errorBody('demo.storage_required', '项目与看板需要 SQLite 存储') };
}

const TASK_ERRORS = {
  not_found: { status: 404, code: 'demo.not_found', message: '任务不存在' },
  project_not_found: { status: 400, code: 'demo.invalid_input', message: '项目不存在' },
  parent_not_found: { status: 400, code: 'demo.invalid_input', message: '父任务不存在' },
  dependency_not_found: { status: 400, code: 'demo.invalid_input', message: '依赖的任务不存在' },
  invalid_input: { status: 400, code: 'demo.invalid_input', message: '入参无效' },
  version_conflict: { status: 409, code: 'demo.version_conflict', message: '任务已被其他端修改，请刷新后重试' },
  illegal_transition: { status: 409, code: 'demo.illegal_transition', message: '已取消的任务不能移到看板' },
};

function fail(code, extra = {}) {
  const known = TASK_ERRORS[code] || { status: 500, code: 'demo.storage_error', message: '存储写入失败' };
  const message = code === 'parent_cycle' ? '父子任务不能互为上级（会成环）'
    : code === 'dependency_cycle' ? '任务依赖不能成环：' + (Array.isArray(extra.cycle) ? extra.cycle.join(' → ') : '')
      : known.message;
  const bodyCode = code === 'parent_cycle' || code === 'dependency_cycle' ? 'demo.cycle' : known.code;
  return { status: code === 'parent_cycle' || code === 'dependency_cycle' ? 409 : known.status, body: errorBody(bodyCode, message) };
}

const ORGANIZATION_KEYS = Object.freeze(['projectId', 'parentId', 'priority', 'tags', 'dependsOn']);
// R5：expectedVersion 是并发元数据，不是组织字段本身（写前单独取出，不参与字段归一）。
const ORGANIZATION_META_KEYS = Object.freeze(['expectedVersion']);

function normalizeOrganizationPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, reason: '请求体必须是对象' };
  }
  const keys = Object.keys(input);
  if (!keys.length) return { ok: false, reason: '没有要更新的字段' };
  const unknown = keys.filter((key) => !ORGANIZATION_KEYS.includes(key) && !ORGANIZATION_META_KEYS.includes(key));
  if (unknown.length) return { ok: false, reason: '不支持的字段：' + unknown.join(',') };
  const patch = {};
  if (Object.hasOwn(input, 'projectId')) {
    const checked = normalizeProjectId(input.projectId);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    patch.projectId = checked.projectId;
  }
  if (Object.hasOwn(input, 'parentId')) {
    const checked = normalizeParentId(input.parentId);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    patch.parentId = checked.parentId;
  }
  if (Object.hasOwn(input, 'priority')) {
    if (input.priority === null) patch.priority = null;
    else {
      const priority = normalizePriority(input.priority);
      if (priority === null) return { ok: false, reason: 'priority 只能是 high/med/low 或 null' };
      patch.priority = priority;
    }
  }
  if (Object.hasOwn(input, 'tags')) {
    const checked = normalizeTags(input.tags);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    patch.tags = checked.tags;
  }
  if (Object.hasOwn(input, 'dependsOn')) {
    const checked = normalizeDependsOn(input.dependsOn);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    patch.dependsOn = checked.dependsOn;
  }
  return { ok: true, patch };
}

export function updateTaskOrganization(actor, taskId, input) {
  if (!taskBoardEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  const normalized = normalizeOrganizationPatch(input);
  if (!normalized.ok) return { status: 400, body: errorBody('demo.invalid_input', normalized.reason) };
  let result;
  try {
    result = writeOrganization(actor, String(taskId || ''), normalized.patch, new Date().toISOString(),
      { expectedVersion: Number.isInteger(input.expectedVersion) ? input.expectedVersion : null });
  } catch {
    return { status: 503, body: errorBody('demo.storage_error', '任务组织字段写入失败，请重试') };
  }
  if (!result.ok) return fail(result.code, result);
  return { status: 200, body: { object: 'task', task: result.task, changed: result.changed } };
}

export function moveTaskOnBoard(actor, taskId, status) {
  if (!taskBoardEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  if (typeof status !== 'string' || !status.trim()) {
    return { status: 400, body: errorBody('demo.invalid_input', 'boardStatus 必须是 todo/in_progress/done') };
  }
  let result;
  try {
    result = setBoardStatus(actor, String(taskId || ''), status.trim());
  } catch {
    return { status: 503, body: errorBody('demo.storage_error', '看板状态写入失败，请重试') };
  }
  if (!result.ok) return fail(result.code, result);
  return { status: 200, body: { object: 'task', task: result.task, changed: result.changed } };
}

export function getTaskBoard(actor, { projectId = null } = {}) {
  if (!taskBoardEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  let filter = null;
  if (projectId !== null && projectId !== undefined && projectId !== '') {
    const checked = normalizeProjectId(projectId);
    if (!checked.ok) return { status: 400, body: errorBody('demo.invalid_input', checked.reason) };
    if (checked.projectId !== null && !getProject(actor, checked.projectId)) {
      return { status: 404, body: errorBody('demo.not_found', '项目不存在') };
    }
    filter = checked.projectId;
  }
  let tasks;
  try {
    tasks = boardTasks(actor, { projectId: filter });
  } catch {
    return { status: 503, body: errorBody('demo.storage_error', '看板读取失败，请重试') };
  }
  const ordered = orderBoardTasks(tasks);
  const columns = BOARD_COLUMNS.map((column) => ({
    key: column.key,
    title: column.title,
    items: ordered.filter((task) => boardColumnOf(task) === column.key),
  }));
  const counts = {};
  for (const column of columns) counts[column.key] = column.items.length;
  const projects = listProjects(actor).filter((project) => project.status === 'active');
  return {
    status: 200,
    body: { object: 'board', projectId: filter, columns, counts, projects, total: ordered.length },
  };
}
