import { overrideNotificationAction } from '../contracts/notificationAction.js';

export const BRAKE_RULES = Object.freeze([
  { ruleId:'brake-01', code:'user_muted', label:'任务静音' },
  { ruleId:'brake-02', code:'suppressed', label:'主题屏蔽' },
  { ruleId:'brake-03', code:'exec_failed', label:'执行未成功' },
  { ruleId:'brake-04', code:'user_deferred', label:'稍后提醒' },
  { ruleId:'brake-05', code:'not_now', label:'当前时机' },
  { ruleId:'brake-06', code:'user_dismiss', label:'已忽略' },
  { ruleId:'brake-07', code:'user_not_interested', label:'不感兴趣' },
  { ruleId:'brake-08', code:'candidate_ineligible', label:'候选不可投递' },
  { ruleId:'brake-99', code:'unclassified', label:'待核实的暂缓' },
].map(Object.freeze));

export const brakeRuleForCode = code => BRAKE_RULES.find(rule => rule.code === code) || null;
export function brakeRecordOf({ taskId, gate } = {}) {
  if (!gate || typeof gate !== 'object' || gate.hold !== true) return null;
  const rule = brakeRuleForCode(gate.code) || brakeRuleForCode('unclassified');
  const reason = typeof gate.reason === 'string' && gate.reason.trim()
    ? gate.reason : '当前条件尚未满足，需要你确认这条是否应该告诉你';
  return { object:'brake', taskId, hold:true, code:gate.code, brakeRuleId:rule.ruleId,
    reason:reason.length >= 4 && ![gate.code,rule.ruleId,rule.label].includes(reason) ? reason : '暂缓原因：' + reason,
    negotiable:true, feedbackAction: overrideNotificationAction(taskId) };
}

export function withBrake(taskId, gate) {
  const record = brakeRecordOf({taskId,gate});
  return record ? {...gate,...record} : gate;
}
