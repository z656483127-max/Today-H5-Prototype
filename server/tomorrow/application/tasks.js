import { storeForOwner } from '../authn/ownerStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { applyDisposition } from '../taskDisposition.js';
import { recoverPlan } from '../planService.js';
import { projectTask } from '../taskProjection.js';
import { errorBody } from '../errorEnvelope.js';
import { runOne } from '../taskWorker.js';

export function listTasks(actor, limit) {
  return storeForOwner(actor).tasks.list({ limit }).map(projectTask);
}

export function getTask(actor, id) {
  const task = storeForOwner(actor).tasks.get(id);
  return task ? projectTask(task) : null;
}

export async function changeTaskDisposition(actor, taskId, action) {
  const store = storeForOwner(actor);
  if (action === 'recover') {
    const r = await recoverPlan({ taskId, taskStore: store, actor });
    if (!r.ok) {
      const code = r.status === 404 ? 'demo.not_found' : r.conflict ? 'demo.conflict'
        : r.status === 'needs_reconciliation' ? 'demo.reconciliation_required' : 'demo.storage_error';
      return { status: r.status === 404 ? 404 : 409, body: errorBody(code, r.error || '失败') };
    }
    return { status: 200, body: { object: 'task', task: projectTask(r.task), recovered: r.recovered,
      executed: r.executed, duplicate: r.duplicate, action } };
  }
  const r = applyDisposition(store, taskId, action);
  if (r.status !== 200) {
    const code = { 404: 'demo.not_found', 400: 'demo.invalid_action', 409: 'demo.illegal_transition' }[r.status] || 'demo.storage_error';
    return { status: r.status, body: errorBody(code, r.error || '失败') };
  }
  return { status: 200, body: { object: 'task', task: projectTask(r.task), unchanged: r.unchanged, action } };
}

// DSH 任务单 ③（2026-12-06）：任务页「改时间」。dueAt 更新走版本 CAS（expectedVersion 放进 patch，
// store 的 expectedVersionOfTaskPatch 会优先从 options 再 patch 取，owner 包装不传第 4 参也能生效）——
// 陈旧版本 409，绝不盲写。dueAt 本身不推进权威版本（与 store 契约一致：只有内容字段推进）。
export function changeTaskDueAt(actor, taskId, { dueAt, expectedVersion } = {}) {
  const store = storeForOwner(actor);
  const task = store.tasks.get(taskId);
  if (!task) return { status: 404, body: errorBody('demo.not_found', '任务不存在') };
  if (dueAt !== null && !Number.isFinite(dueAt)) {
    return { status: 400, body: errorBody('demo.invalid_input', '到期时间无效（毫秒时间戳或 null）') };
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return { status: 400, body: errorBody('demo.invalid_input', '任务版本无效，请刷新后重试') };
  }
  const disp = String(task.disposition || 'pending');
  if (disp === 'done' || disp === 'cancelled') {
    return { status: 409, body: errorBody('demo.illegal_transition', '已完成或已取消的任务不能再改时间') };
  }
  const r = store.tasks.update(taskId, { dueAt, expectedVersion });
  if (!r || r.ok === false) {
    if (r && r.code === 'version_conflict') return { status: 409, body: errorBody('demo.version_conflict', '任务在别处变过，已读回最新版本，请再试一次') };
    if (r && r.code === 'task_version_unavailable') return { status: 409, body: errorBody('demo.task_version_unavailable', '该任务暂无权威版本，请刷新后重试') };
    if (r && r.code === 'not_found') return { status: 404, body: errorBody('demo.not_found', '任务不存在') };
    return { status: 500, body: errorBody('demo.storage_error', (r && r.error) || '存储更新失败') };
  }
  return { status: 200, body: { object: 'task', task: projectTask(store.tasks.get(taskId)), action: 'reschedule', dueAt } };
}

// DSH 任务单 ③（2026-12-06）：任务页「删除」。最小实现：删 tasks 行本身；
// 相关回执/台账/推送额度等派生数据不级联清理（账号级 purge 已有独立流程）。
export function deleteTask(actor, taskId) {
  const store = storeForOwner(actor);
  if (!store.tasks.get(taskId)) return { status: 404, body: errorBody('demo.not_found', '任务不存在') };
  const r = store.tasks.remove(taskId);
  if (!r || !r.removed) return { status: 500, body: errorBody('demo.storage_error', '删除未生效，请重试') };
  return { status: 200, body: { object: 'task', id: taskId, removed: true } };
}

export function changeTaskState(actor, taskId, state) {
  if (!storeForOwner(actor).tasks.get(taskId)) {
    return { status: 404, body: errorBody('demo.not_found', 'task not found') };
  }
  const feedback = defaultFeedbackStore();
  const r = state === 'pending' ? feedback.restoreTaskState({ taskId, actor })
    : feedback.setTaskState({ taskId, actor, state });
  if (!r.ok) return { status: 400, body: errorBody('demo.invalid_input', r.message) };
  return { status: 200, body: { object: 'taskState', taskId, state: r.state } };
}

export function listTaskStates(actor) {
  const fb = defaultFeedbackStore();
  const items = fb.listTaskStates({ actor });
  const project = (x) => ({ taskId: x.taskId, state: x.state, deferredUntil: x.deferredUntil || null });
  const muted = items.filter((x) => x.state === 'muted').map(project);
  const deferred = items.filter((x) => x.state === 'deferred').map(project);
  return { object: 'list', items, muted, deferred, counts: { muted: muted.length, deferred: deferred.length } };
}


export async function getTaskDetail(actor,id,stateHeader){
  const task=getTask(actor,id);
  if(!task)return {status:404,body:errorBody('demo.not_found','任务不存在')};
  const {readTaskCard}=await import('./cardActions.js');
  let current;
  try { current=await readTaskCard(actor,id,stateHeader); }
  catch { return {status:503,body:errorBody('card.storage_error','详情暂时不可用，请重试')}; }
  if(current.status!==200)return current;
  return {status:200,body:{object:'task',task:{...task,card:current.body.card}}};
}

// 聊天里建的提醒（task_create）落库后直接收口为「已记下」（cc 2026-12-06 全链审计·存储刀→呈现刀）：
// 这类任务没有要执行的整理步骤，此前一直停在 queued，任务页永远显示「排队中」，像卡住了。
// 走同一个 Worker 认领 → 成功，成果不另列事项（任务名就是这件事；到期由 dueAt 显示，不编造时间）。
export async function settleChatTask(store, taskId, title) {
  const name = String(title || '').trim() || '未命名任务';
  return runOne(store, () => ({ title: name, items: [],
    uncertainties: [], mode: 'chat', modeLabel: '聊天里记下', sourceText: name, progress: 100 }),
    { workerId: 'chat-task', taskId, operationId: 'chat-task:' + taskId, now: Date.now });
}
