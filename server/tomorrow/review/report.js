// P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：报告正文与模型输入【shared-contract】。
//
// 两个职责都是纯文本拼装，零 IO、零依赖（只依赖 period.js 的星期标签）：
//   1) ruleReport(stats)    —— 确定性规则版复盘：四个数 + 每日明细 + 下一期计划，模型不可用时兜底；
//   2) promptPayload(stats) —— 给模型的数据块：只有聚合数字与逐日计数，不含任务标题/记忆原文（最小外发）。
// 另外提供 statsSignature：同一周期的统计快照指纹，用来判断落库报告是否 stale（数据变了没重生成）。
import { weekdayLabelOf } from './period.js';

const KIND_LABEL = Object.freeze({ week: '本周', month: '本月' });
const PREV_LABEL = Object.freeze({ week: '上周', month: '上月' });

/** 百分比展示：null（分母 0 / 未接入）→「暂无」，不显示假 0%。 */
export function formatPercent(rate) {
  if (rate === null || rate === undefined || !Number.isFinite(Number(rate))) return '暂无';
  return Math.round(Number(rate) * 100) + '%';
}

/** 百分比点差展示：null 任一侧 →「无法对比」；0 →「持平」。 */
export function formatDelta(current, previous) {
  if (current === null || current === undefined || previous === null || previous === undefined
    || !Number.isFinite(Number(current)) || !Number.isFinite(Number(previous))) return '无法对比';
  const points = Math.round((Number(current) - Number(previous)) * 1000) / 10;
  if (points === 0) return '持平';
  return (points > 0 ? '+' : '') + points + 'pp';
}

/** 统计快照指纹：同一周期的数字没变 → 报告不算 stale。顺序固定，避免 JSON 键序漂移。 */
export function statsSignature(scorecard, stats) {
  const task = (scorecard && scorecard.taskCompletion) || {};
  const habit = (scorecard && scorecard.habitCheckin) || {};
  const schedule = (scorecard && scorecard.scheduleCount) || {};
  const memory = (scorecard && scorecard.memoryAdded) || {};
  // 修（2026-12-13 DSH，Codex 发现的风险二）：正文还依赖每日分布（heatmap）与上期对比（trend），
  // 只比汇总数字会让「同汇总、不同分布」（如同周日程从周一挪到周二）命中旧缓存、返回过期正文。
  const extra = stats || {};
  return JSON.stringify([
    Number(task.done) || 0,
    Number(task.total) || 0,
    task.rate === null || task.rate === undefined ? null : Number(task.rate),
    habit.available === false ? 0 : 1,
    Number(habit.checked) || 0,
    Number(habit.expected) || 0,
    habit.rate === null || habit.rate === undefined ? null : Number(habit.rate),
    Number(schedule.count) || 0,
    Number(memory.count) || 0,
    Array.isArray(extra.heatmap) ? extra.heatmap : [],
    Array.isArray(extra.trend) ? extra.trend : [],
  ]);
}

function previousEntry(trend) {
  if (!Array.isArray(trend) || trend.length < 2) return null;
  return trend[trend.length - 2];
}

function activeDayLines(stats) {
  const heatmap = Array.isArray(stats && stats.heatmap) ? stats.heatmap : [];
  return heatmap
    .filter((row) => row && (row.tasksDone || row.checkins || row.scheduleCount || row.memoriesAdded))
    .map((row) => {
      const weekday = weekdayLabelOf(row.day);
      return '- ' + row.day.slice(5) + (weekday ? '（' + weekday + '）' : '') + '：完成 ' + row.tasksDone
        + ' · 打卡 ' + row.checkins + ' · 日程 ' + row.scheduleCount + ' · 记忆 ' + row.memoriesAdded;
    });
}

function planLines(stats) {
  const scorecard = (stats && stats.scorecard) || {};
  const task = scorecard.taskCompletion || {};
  const habit = scorecard.habitCheckin || {};
  const schedule = scorecard.scheduleCount || {};
  const lines = [];
  const nextLabel = stats && stats.kind === 'month' ? '下月' : '下一周';
  const undone = (Number(task.total) || 0) - (Number(task.done) || 0);
  if (undone > 0) {
    lines.push('- 本期 ' + undone + ' 项任务没完成，' + nextLabel + '先收掉它们（完成率 ' + formatPercent(task.rate) + '）。');
  }
  if (habit.available !== false && Number(habit.expected) > Number(habit.checked)) {
    lines.push('- 习惯还差 ' + (Number(habit.expected) - Number(habit.checked)) + ' 次，' + nextLabel + '先补上。');
  }
  if (Number(schedule.count) > 0) {
    lines.push('- 日程 ' + Number(schedule.count) + ' 条，提前留出准备时间，别挤在同一天。');
  }
  if (!lines.length) {
    lines.push('- 本期记录不多，' + nextLabel + '先记一件事（任务或日程都算），下次复盘就能看到真实进展。');
  }
  return lines.slice(0, 3);
}

/**
 * 确定性规则版复盘（Markdown）。永不返回空串：没有数据也如实说「记录不多」。
 * @param {object} stats computeStats 的输出 + kind
 */
export function ruleReport(stats) {
  const scorecard = (stats && stats.scorecard) || {};
  const task = scorecard.taskCompletion || {};
  const habit = scorecard.habitCheckin || {};
  const schedule = scorecard.scheduleCount || {};
  const memory = scorecard.memoryAdded || {};
  const label = KIND_LABEL[(stats && stats.kind) || 'week'] || '本期';
  const previous = previousEntry(stats && stats.trend);
  const lines = [];
  lines.push('## ' + label + '复盘 · ' + ((stats && stats.period && stats.period.label) || ''));
  lines.push('');
  if (stats && stats.empty) {
    lines.push('这' + (stats.kind === 'month' ? '个' : '') + (stats.kind === 'week' ? '周' : '月')
      + '记录不多：任务 0 条、日程 0 条、记忆新增 0 条。');
    lines.push('');
  }
  lines.push('### ' + label + '数据');
  lines.push('- 任务完成率：' + formatPercent(task.rate) + '（完成 ' + (Number(task.done) || 0) + ' / 涉及 ' + (Number(task.total) || 0) + '）');
  lines.push('- 习惯打卡率：' + (habit.available === false ? '习惯还没接入' : formatPercent(habit.rate) + '（打卡 ' + (Number(habit.checked) || 0) + ' / 应打 ' + (Number(habit.expected) || 0) + '）'));
  lines.push('- 日程：' + (Number(schedule.count) || 0) + ' 条');
  lines.push('- 记忆新增：' + (Number(memory.count) || 0) + ' 条');
  lines.push('');
  const dayLines = activeDayLines(stats);
  if (dayLines.length) {
    lines.push('### 每天');
    lines.push(...dayLines);
    lines.push('');
  }
  lines.push('### ' + (stats && stats.kind === 'month' ? '下月' : '下一周') + '计划');  lines.push(...planLines(stats || {}));
  const previousLine = previous && previous.taskRate !== null && previous.taskRate !== undefined && task.rate !== null
    ? (PREV_LABEL[(stats && stats.kind) || 'week'] || '上期') + '完成率 ' + formatPercent(previous.taskRate) + ' → 本期 ' + formatPercent(task.rate) + '（' + formatDelta(task.rate, previous.taskRate) + '）'
    : null;
  if (previousLine) {
    lines.push('');
    lines.push('> ' + previousLine);
  }
  return lines.join('\n');
}

/**
 * 给模型的数据块：只含聚合数字与逐日计数（不含任务标题/记忆原文）。
 * 提示词（prompts/files.js WEEKLY_REVIEW_SYSTEM / MONTHLY_REVIEW_SYSTEM）要求模型只引用这里出现的事实。
 */
export function promptPayload(stats) {
  const scorecard = (stats && stats.scorecard) || {};
  const task = scorecard.taskCompletion || {};
  const habit = scorecard.habitCheckin || {};
  const schedule = scorecard.scheduleCount || {};
  const memory = scorecard.memoryAdded || {};
  const kind = (stats && stats.kind) || 'week';
  const label = KIND_LABEL[kind] || '本期';
  const lines = [];
  lines.push('周期：' + label + '（' + ((stats && stats.period && stats.period.label) || '') + '）');
  if (stats && stats.empty) lines.push('说明：本期几乎没有记录，请如实写「记录不多」，不要编数字。');
  lines.push('任务：完成 ' + (Number(task.done) || 0) + ' / 涉及 ' + (Number(task.total) || 0) + '，完成率 ' + formatPercent(task.rate));
  lines.push(habit.available === false
    ? '习惯：本期没有接入习惯数据（不要编造打卡数字）'
    : '习惯：打卡 ' + (Number(habit.checked) || 0) + ' / 应打 ' + (Number(habit.expected) || 0) + '，打卡率 ' + formatPercent(habit.rate));
  lines.push('日程：' + (Number(schedule.count) || 0) + ' 条');
  lines.push('记忆新增：' + (Number(memory.count) || 0) + ' 条');
  const heatmap = Array.isArray(stats && stats.heatmap) ? stats.heatmap : [];
  const active = heatmap.filter((row) => row && (row.tasksDone || row.checkins || row.scheduleCount || row.memoriesAdded));
  if (active.length) {
    lines.push('每日（完成/打卡/日程/记忆）：');
    for (const row of active) lines.push('- ' + row.day + '：' + row.tasksDone + ' / ' + row.checkins + ' / ' + row.scheduleCount + ' / ' + row.memoriesAdded);
  }
  const previous = previousEntry(stats && stats.trend);
  if (previous) {
    lines.push('上一期对比：任务完成率 ' + formatPercent(previous.taskRate) + ' → ' + formatPercent(task.rate)
      + '（' + formatDelta(task.rate, previous.taskRate) + '）；日程 ' + (Number(previous.scheduleCount) || 0)
      + ' → ' + (Number(schedule.count) || 0) + '；记忆 ' + (Number(previous.memoryAdded) || 0) + ' → ' + (Number(memory.count) || 0));
  }
  return lines.join('\n');
}
