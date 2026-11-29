// B1a #57 双模式对照渲染（规则版，非 user_state）：同一批任务数据 → Today 模式 / Tomorrow 模式两套视图。
// Today 模式 = 材料行为（简化口径）：全部 push、无理由、无形态选择（B2 概念口径：Today 无差别全推）。
// Tomorrow 模式 = OWN 决策链（与 feed route 同链同源：muted > feedback(dismiss/not_interested) >
//   disposition > preference > context）+ 九态映射 + 形态选择。
// 本模块只「组装」既有纯函数，不复制实现：
//   preferences.applyPrefsToDecision · feedbackShadow.shadowFor · feedbackDecision.applyFeedbackDecision ·
//   contextDecision.applyContext · briefForm.selectForm · brief.briefOf
// 九态名：四态→九态映射采用 B2 概念口径（keep→push / reform→push_reform / defer→deferred_dnd / drop→no_delivery），
//   另有 suppressed（屏蔽链抑制）。九态全名单待复审泳道冻结（v1 §八①），规则版先落已命名 5 态 + 抑制态。

import { applyPrefsToDecision } from './preferences.js';
import { shadowFor } from './feedbackShadow.js';
import { applyFeedbackDecision } from './feedbackDecision.js';
import { applyContext } from './contextDecision.js';
import { selectForm } from './briefForm.js';
import { briefOf } from './brief.js';

const DELIVERY_STATE_OF = {
  give_now: 'push',
  give_brief: 'push_reform',
  later: 'deferred_dnd',
  skip: 'no_delivery',
};

function decisionReasonOf({ dismissed, notInterested, decision, ts }) {
  if (ts.state === 'muted') return '已禁提（不再提醒，可恢复）';
  if (dismissed) return notInterested ? '你之前忽略过，也标记了不感兴趣（都可撤回）' : '你之前忽略过（可撤回）';
  if (notInterested) return '已反馈不感兴趣';
  if (decision === 'give_now') return '已保存且未完成，现在给';
  if (decision === 'give_brief') return '给简洁形态';
  if (decision === 'later') return ts.state === 'deferred' ? '已标记稍后（到期自动恢复）' : '用户标记稍后';
  return '执行未成功，不给';
}

// 与 feed route（app/api/tomorrow/feed/route.js）保持同链；字符串同步维护。
export function tomorrowRowOf({ task, actor, prefs, fb, scene = 'work' }) {
  const dis = task.disposition || 'pending';
  const ts = fb.getTaskState({ taskId: task.id, actor }) || { state: 'pending' };
  const kinds = fb.feedbackKindsFor({ taskId: task.id, actor }) || [];
  const dismissed = kinds.includes('dismiss');
  const notInterested = kinds.includes('not_interested');
  let base;
  if (ts.state === 'muted') base = 'skip';
  else if (task.status !== 'succeeded') base = 'skip';
  else if (notInterested || dismissed) base = 'skip';
  else if (ts.state === 'deferred' || dis === 'deferred') base = 'later';
  else if (dis === 'done') base = 'give_brief';
  else base = 'give_now';
  const applied = applyPrefsToDecision(base, prefs);
  const shadow = shadowFor({ store: fb, actor, task });
  const adjusted = applyFeedbackDecision(applied.decision, shadow);
  const contextual = applyContext({ context: scene, decision: adjusted.decision, reason: '' });
  const decision = contextual.decision;
  const deliveryState = ts.state === 'muted' ? 'suppressed' : (DELIVERY_STATE_OF[decision] || 'push');
  const formSel = selectForm({ state: deliveryState, preference: prefs, scene });
  const decisionReason = decisionReasonOf({ dismissed, notInterested, decision, ts });
  const reason = ['OWN 规则版：' + decisionReason, formSel.reason]
    .concat(applied.reasonSuffix ? [applied.reasonSuffix] : [])
    .concat(adjusted.policy.applied ? ['根据有效的同主题反馈改为简洁呈现（可撤回）'] : [])
    .join('；');
  return {
    id: task.id,
    title: task.name,
    decision,
    deliveryState,
    form: formSel.form,
    formReason: formSel.reason,
    reason,
    brief: briefOf(task),
  };
}

export function todayRowOf(task) {
  return {
    id: task.id,
    title: task.name,
    decision: 'push',
    deliveryState: 'push',
    form: 'full',
    formReason: 'Today 模式（材料行为）：全部推送、无形态选择',
    reason: 'Today 模式（材料行为）：全部推送、无理由',
    brief: briefOf(task),
  };
}

export function contrastOf({ store: _store, fb, actor, prefs = [], scene = 'work', tasks = [] }) {
  return {
    mode: 'rule',
    today: tasks.map(todayRowOf),
    tomorrow: tasks.map((t) => tomorrowRowOf({ task: t, actor, prefs, fb, scene })),
  };
}
