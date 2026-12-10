// C 线 · 底座第三期：计划回执（DSH 2026-12-10）【L3 运行时纯规则】
// 口径（任务卡 C3/C4）：回复里列出计划与每步状态；状态只按 executePlan 的真实结果写——
//   完成（有结果依据）/ 没做成（给了原因）/ 没开始（依赖没成）/ 停了（用户停/时间到）。
// 绝不出现「说做了没做」：没有 done 的步骤一个字都不会写成「完成」。
// 纯函数：输入 plan + results，输出给人看的纯文本；不读存储、不调模型。
const STATUS = Object.freeze({ done: '✅ 完成', failed: '❌ 没做成', skipped: '⏭ 没开始', stopped: '⏸ 停了' });

function oneLine(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

function stepLine(step, result) {
  const capability = step.capability ? '（' + step.capability + '）' : '';
  const status = (result && STATUS[result.status]) || STATUS.skipped;
  let detail = '';
  if (result && result.status === 'done' && result.noop) {
    return step.n + '. ' + oneLine(step.action, 60) + capability + ' — ➖ 无事可做：' + (oneLine(result.evidence, 140) || '没有需要处理的');
  } else if (result && result.status === 'done') {
    detail = '：' + (oneLine(result.evidence, 140) || '有结果');
    if (result.attempt > 1) detail += '（重试 ' + (result.attempt - 1) + ' 次后成了）';
  } else if (result && result.status === 'failed') {
    detail = '：' + (oneLine(result.reason, 100) || '这一步没跑成');
    if (result.attempt > 1) detail += '（试了 ' + result.attempt + ' 次）';
  } else if (result && result.status === 'stopped') {
    detail = '：' + (oneLine(result.reason, 100) || '没有开始');
  } else if (result && result.status === 'skipped') {
    detail = '：' + (oneLine(result.reason, 100) || '前面的步骤没做成');
  } else {
    detail = '：没有执行结果';
  }
  return step.n + '. ' + oneLine(step.action, 60) + capability + ' — ' + status + detail;
}

/**
 * @param {{ plan, results, mode?: 'completed'|'paused'|'stopped' }} input
 * @returns {string} 用户可见回执（保存进消息、也逐字等于用户看到的正文）
 */
export function formatPlanReceipt({ plan, results = [], mode = 'completed' } = {}) {
  const steps = plan && Array.isArray(plan.steps) ? plan.steps : [];
  const byNo = new Map((Array.isArray(results) ? results : []).map((r) => [r.n, r]));
  const doneCount = (Array.isArray(results) ? results : []).filter((r) => r.status === 'done').length;
  const remaining = steps.length - doneCount;
  const head = mode === 'paused'
    ? '计划（共 ' + steps.length + ' 步）—— 做到第 ' + doneCount + ' 步先停在这里：'
    : mode === 'stopped'
      ? '计划（共 ' + steps.length + ' 步）—— 已按你说的停：'
      : '计划（共 ' + steps.length + ' 步，按顺序做的）：';
  const lines = [head];
  for (const step of steps) lines.push(stepLine(step, byNo.get(step.n)));
  if (mode === 'paused') {
    lines.push('（回「继续」我接着做剩下的 ' + remaining + ' 步；回「停」就不做了。）');
  } else if (mode === 'stopped') {
    lines.push('（剩下的 ' + remaining + ' 步不再执行。要做别的直接说。）');
  } else {
    lines.push('（每一步都是真执行过、有结果依据才写「完成」；没做成的照实标了原因。）');
  }
  return lines.join('\n');
}

/** 短摘要（给 SSE plan.done / 运行观测用，不进正文）：只含步骤号/能力/状态。 */
export function summarizeResults(results = []) {
  return (Array.isArray(results) ? results : []).map((r) => ({ n: r.n, capability: r.capability, status: r.status, attempt: r.attempt, code: r.code || null, ms: r.ms || 0 }));
}
