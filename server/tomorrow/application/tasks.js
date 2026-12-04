import { storeForOwner } from '../authn/ownerStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { applyDisposition } from '../taskDisposition.js';
import { recoverPlan } from '../planService.js';
import { projectTask } from '../taskProjection.js';
import { errorBody } from '../errorEnvelope.js';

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
