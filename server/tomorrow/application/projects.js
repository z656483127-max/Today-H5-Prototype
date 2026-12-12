// L4 项目应用服务（P0 任务系统，2026-12-12）：项目 CRUD 的输入规范化、重名冲突与 owner 边界。
// 项目只是任务归属维度（不改变任务执行/处置轴）；删除项目把任务归属置空，不删任务。
import { storeBackend } from '../../store/index.js';
import { errorBody } from '../errorEnvelope.js';
import {
  DEFAULT_PROJECT_COLOR,
  normalizeProjectColor,
  normalizeProjectName,
  normalizeProjectStatus,
} from '../contracts/taskBoard.js';
import {
  createProject as createStoredProject,
  deleteProject as deleteStoredProject,
  findProjectByName,
  getProject,
  listProjects as listStoredProjects,
  updateProject as updateStoredProject,
} from '../projects/projectStore.js';
import { taskBoardEnabled } from './taskBoard.js';

function disabled() {
  return { status: 404, body: errorBody('demo.feature_disabled', '项目功能未开启（TOMORROW_TASK_BOARD=0）') };
}

function storageUnavailable() {
  return { status: 503, body: errorBody('demo.storage_required', '项目需要 SQLite 存储') };
}

function storageError() {
  return { status: 503, body: errorBody('demo.storage_error', '项目存储失败，请重试') };
}

export function listProjectItems(actor) {
  if (!taskBoardEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  try {
    return { status: 200, body: { object: 'list', items: listStoredProjects(actor) } };
  } catch { return storageError(); }
}

export function createProject(actor, input = {}) {
  if (!taskBoardEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  const checkedName = normalizeProjectName(input && input.name);
  if (!checkedName.ok) return { status: 400, body: errorBody('demo.invalid_input', checkedName.reason) };
  const checkedColor = normalizeProjectColor(input.color);
  if (!checkedColor.ok) return { status: 400, body: errorBody('demo.invalid_input', checkedColor.reason) };
  try {
    if (findProjectByName(actor, checkedName.name)) {
      return { status: 409, body: errorBody('demo.conflict', '已有同名项目：「' + checkedName.name + '」') };
    }
    const project = createStoredProject(actor, {
      name: checkedName.name,
      color: checkedColor.color || DEFAULT_PROJECT_COLOR,
    });
    return { status: 201, body: { object: 'project', project } };
  } catch { return storageError(); }
}

export function updateProject(actor, projectId, input = {}) {
  if (!taskBoardEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  const id = String(projectId || '');
  try {
    if (!getProject(actor, id)) return { status: 404, body: errorBody('demo.not_found', '项目不存在') };
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { status: 400, body: errorBody('demo.invalid_input', '请求体必须是对象') };
    }
    const keys = Object.keys(input);
    if (!keys.length) return { status: 400, body: errorBody('demo.invalid_input', '没有要更新的字段') };
    const unknown = keys.filter((key) => !['name', 'color', 'status'].includes(key));
    if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '不支持的字段：' + unknown.join(',')) };
    const patch = {};
    if (Object.hasOwn(input, 'name')) {
      const checked = normalizeProjectName(input.name);
      if (!checked.ok) return { status: 400, body: errorBody('demo.invalid_input', checked.reason) };
      if (findProjectByName(actor, checked.name, { excludeId: id })) {
        return { status: 409, body: errorBody('demo.conflict', '已有同名项目：「' + checked.name + '」') };
      }
      patch.name = checked.name;
    }
    if (Object.hasOwn(input, 'color')) {
      const checked = normalizeProjectColor(input.color);
      if (!checked.ok) return { status: 400, body: errorBody('demo.invalid_input', checked.reason) };
      if (checked.color === undefined) return { status: 400, body: errorBody('demo.invalid_input', '颜色必须是 #RRGGBB') };
      patch.color = checked.color;
    }
    if (Object.hasOwn(input, 'status')) {
      const status = normalizeProjectStatus(input.status);
      if (status === null) return { status: 400, body: errorBody('demo.invalid_input', 'status 只能是 active/archived') };
      patch.status = status;
    }
    const result = updateStoredProject(actor, id, patch);
    if (!result.ok) return { status: 404, body: errorBody('demo.not_found', '项目不存在') };
    return { status: 200, body: { object: 'project', project: result.project, changed: result.changed } };
  } catch { return storageError(); }
}

export function deleteProject(actor, projectId) {
  if (!taskBoardEnabled()) return disabled();
  if (storeBackend !== 'sqlite') return storageUnavailable();
  try {
    const result = deleteStoredProject(actor, String(projectId || ''));
    if (!result.ok) return { status: 404, body: errorBody('demo.not_found', '项目不存在') };
    return { status: 200, body: { object: 'project', id: result.id, removed: true, unassignedTasks: true } };
  } catch { return storageError(); }
}
