import { storeForOwner } from '../authn/ownerStore.js';
import { createWakeStore } from '../../store/wakeStore.js';
import { errorBody } from '../errorEnvelope.js';

function updateWake(perform, response) {
  try {
    const result = perform(createWakeStore());
    return result.ok ? { status: 200, body: response(result) }
      : { status: 503, body: errorBody('demo.storage_error', result.message) };
  } catch (error) {
    return { status: 503, body: errorBody('demo.storage_error', String(error?.message || error)) };
  }
}

export function wakeTask(actor, taskId) {
  if (!storeForOwner(actor).tasks.get(taskId)) {
    return { status: 404, body: errorBody('demo.not_found', '任务不存在') };
  }
  return updateWake(store => store.wake(actor, taskId),
    result => ({ object: 'wake', wake: result.wake, note: '今天照办，明天恢复按参数判断' }));
}

export function revokeWake(actor, taskId) {
  return updateWake(store => store.revoke(actor, taskId),
    result => ({ object: 'wake-revoked', taskId, removed: result.removed }));
}
