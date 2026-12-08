import { effectiveTaskState } from '../preferences.js';
import { topicTextOfTask } from '../feedbackShadow.js';
import { checkSuppression } from '../suppression.js';
import { reasonOf } from './reasons/catalog.js';

export function taskSignalsOf(t, tsRec, kinds, now) {
  const taskState = effectiveTaskState(tsRec, now);

  const dis = t.disposition || 'pending';
  const deferred = taskState === 'deferred' || dis === 'deferred';
  let drop = null;
  if (t.status !== 'succeeded') drop = { code: 'EXEC_FAILED', text: '执行状态：' + t.status };
  else if (kinds.includes('dismiss')) drop = { code: 'USER_DISMISS', text: '你的显式反馈「忽略」，优先于参数判断' };
  else if (kinds.includes('not_interested')) drop = { code: 'USER_NOT_INTERESTED', text: '你的显式反馈「不感兴趣」，优先于参数判断' };
  return { tsRec, taskState, kinds, dis, deferred, drop };
}

export function taskSuppression(task, { suppressionRules, now }) {
  const themeText = topicTextOfTask(task);
  return checkSuppression(suppressionRules, { taskId: task.id, theme: themeText, topic: themeText }, { now });
}

export function notificationVerdict(t, ctx, { taskState, kinds, deferred, drop }) {
  if (taskState === 'muted') return { hold: true, code: 'user_muted', reason: reasonOf('MUTED').text };
  const hit = taskSuppression(t, ctx);
  if (hit.blocked) {
    return { hold: true, code: 'suppressed', reason: '屏蔽链：' + (hit.reason || '命中') + '（可撤回）' };
  }
  const code = drop?.code || (deferred ? 'USER_DEFERRED' : null);
  if (!code) return null;
  const reason = reasonOf(code, { status: t.status, alsoNotInterested: kinds.includes('not_interested') });
  return { hold: true, code: code.toLowerCase(), reason: reason.text };
}
