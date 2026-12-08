import { DELIVERY_DECISION_MAP } from '../deliveryStates.js';
import { selectForm } from '../briefForm.js';

// J1（cc 2026-12-06）：第三份手抄映射改为直接读唯一表（label 列：give_brief → push_reform）
const DELIVERY_STATE_OF = Object.fromEntries(Object.entries(DELIVERY_DECISION_MAP).map(([k, v]) => [k, v.label]));

function decisionReasonOf({ dismissed, notInterested, decision, taskState }) {
  if (taskState === 'muted') return '已禁提（不再提醒，可恢复）';
  if (dismissed) return notInterested ? '你之前忽略过，也标记了不感兴趣（都可撤回）' : '你之前忽略过（可撤回）';
  if (notInterested) return '已反馈不感兴趣';
  if (decision === 'give_now') return '已保存且未完成，现在给';
  if (decision === 'give_brief') return '给简洁形态';
  if (decision === 'later') return taskState === 'deferred' ? '已标记稍后（到期自动恢复）' : '用户标记稍后';
  return '执行未成功，不给';
}

export function presentContrastRow({ task, prefs, scene, decisionInputs }) {
  const { taskState, dismissed, notInterested, decision, preferenceReason, feedbackApplied } = decisionInputs;
  const deliveryState = taskState === 'muted' ? 'suppressed' : (DELIVERY_STATE_OF[decision] || 'push');
  const formSel = selectForm({ state: deliveryState, preference: prefs, scene });
  const decisionReason = decisionReasonOf({ dismissed, notInterested, decision, taskState });
  const reason = ['OWN 规则版：' + decisionReason, formSel.reason]
    .concat(preferenceReason ? [preferenceReason] : [])
    .concat(feedbackApplied ? ['根据有效的同主题反馈改为简洁呈现（可撤回）'] : [])
    .join('；');
  return {
    id: task.id,
    title: task.name,
    decision,
    deliveryState,
    form: formSel.form,
    formReason: formSel.reason,
    reason,
  };
}
