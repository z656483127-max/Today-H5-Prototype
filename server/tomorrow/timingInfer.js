// B3 #50 时机判断（规则基线，纯函数）：事前时机判断的真实模型路径禁用——unknown 明确输出，不猜。
// 规则优先级（自解释）：
//   1) taskDue 临近（距 now ≤ 2h）→ now
//   2) 其余 → unknown（不猜）
// 2026-11-30 设计团队裁决（Q2）：去掉「scene=rest → not_now」。休息是情境（影响形态/语气，judge4 按卡片适合情境判断），
//   不是时机；C3 已定不再一刀切，保留会让用户休息时全部漏看。not_now 枚举保留（供显式时机/安静时段来源使用）。
// 输出 rule 如实标注「规则基线时机判断（真实模型路径禁用，unknown 不猜）」。
export const TIMING_WINDOW_MS = 2 * 3600 * 1000;
export const TIMING_RULE_NOTE = '规则基线时机判断（真实模型路径禁用，unknown 不猜）';

export function timingInfer({ scene, hour, taskDue, now = Date.now } = {}) {
  const nowMs = Number.isFinite(now) ? now : Date.now();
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
