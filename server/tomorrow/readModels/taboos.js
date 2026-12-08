import { storeForOwner } from '../authn/ownerStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { topicKey, topicTextOfTask } from '../feedbackShadow.js';
import { createSuppressionStore, isRuleActive } from '../suppression.js';

function taskTitle(task, id) {
  return task ? String(task.name || task.result?.title || task.id || '') : String(id || '');
}

// 两个来源分别容错。一个来源中途不可读时保留此前读到的记录。
export function* tabooCandidates(actor) {
  try {
    const states = defaultFeedbackStore().listTaskStates({ actor });
    for (const rec of (Array.isArray(states) ? states : [])) {
      if (rec?.state !== 'muted') continue;
      const taskId = String(rec.taskId || '');
      const task = storeForOwner(actor).tasks.get(taskId);
      const text = taskTitle(task, taskId);
      const topic = topicKey(topicTextOfTask(task || { id: taskId, name: text }) || text);
      const keys = ['task:' + taskId];
      if (topic) keys.push('topic:' + topic);
      yield { id: 'muted-' + taskId, text, at: rec.updatedAt || '', origin: 'muted', keys };
    }
  } catch { /* 保留其余来源 */ }
  try {
    const all = createSuppressionStore().list(actor, { includeRevoked: true });
    for (const rule of (Array.isArray(all?.rules) ? all.rules : [])) {
      if (!isRuleActive(rule)) continue;
      const text = rule.scope === 'task'
        ? taskTitle(storeForOwner(actor).tasks.get(rule.taskId), rule.taskId)
        : String(rule.topic || rule.taskId || rule.reason || '');
      let key = 'global';
      if (rule.scope === 'task') key = 'task:' + String(rule.taskId || '');
      if (rule.scope === 'theme') key = 'topic:' + topicKey(String(rule.topic || ''));
      yield {
        id: String(rule.id || ''), text, at: rule.createdAt || '', origin: 'rule',
        scope: rule.scope, reason: rule.reason, keys: [key],
      };
    }
  } catch { /* 保留其余来源 */ }
}
