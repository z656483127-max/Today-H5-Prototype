// B3 #50 时机判断（规则基线，纯函数）：事前时机判断的真实模型路径禁用——unknown 明确输出，不猜。
// 规则优先级（自解释）：
//   1) scene='rest' → not_now（「情境=休息，时机不行」→ B2 关键行语义：时机不行 → 全延后，0 给）
//   2) taskDue 临近（距 now ≤ 2h）→ now
//   3) 其余 → unknown（不猜）
// 输出 rule 如实标注「规则基线时机判断（真实模型路径禁用，unknown 不猜）」。
export const TIMING_WINDOW_MS = 2 * 3600 * 1000;
export const TIMING_RULE_NOTE = '规则基线时机判断（真实模型路径禁用，unknown 不猜）';

export function timingInfer({ scene, hour, taskDue, now = Date.now } = {}) {
  const nowMs = Number.isFinite(now) ? now : Date.now();
  if (scene === 'rest') {
    return {
      decision: 'not_now',
      reason: '情境=休息，时机不行',
      keyline: '时机不行 → 全延后（0 给）',
      rule: TIMING_RULE_NOTE,
    };
  }
  const due = typeof taskDue === 'string' ? Date.parse(taskDue) : Number(taskDue);
  if (Number.isFinite(due)) {
    const remain = due - nowMs;
    if (remain <= TIMING_WINDOW_MS) {
      return {
        decision: 'now',
        reason: '任务到期临近（≤ 2 小时）',
        remainMs: remain,
        rule: TIMING_RULE_NOTE,
      };
    }
  }
  return {
    decision: 'unknown',
    reason: '事前时机判断真实模型路径禁用，规则基线不猜',
    hour: Number.isFinite(hour) ? hour : null,
    rule: TIMING_RULE_NOTE,
  };
}
