// A5 · 任务质量报告（G5）：同题重复 / 同题不同截止冲突 / 测试·seed 任务 / 长期逾期。
// 纯函数、只读；只输出「报告 + 建议 + 标记」，**绝不自动合并/删除/改任务**（合并需用户/lead 决策）。
// 口径（与 A1 audit tasks_hygiene 对齐）：
//   open = taskType=plan 且 disposition ∉ {done,cancelled,ignored,archived,merged} 且 status ≠ canceled；
//   归一化标题 = trim + 去空白/标点/符号 + 去前导「去/帮我/提醒我…」 + 去尾部「提醒(我)」；
//   duplicate = 同归一化标题的 open 任务 ≥2；conflict = 该组 open 中 ≥2 个不同的非空 dueAt；
//   test/seed = 标题/描述命中回归测试|回归验证|验收|GA26|测试|虚构|GR2|ttfa1c|链N任务|a5be3a|6d05|14d0|一分钟后|A3 verify；
//   longOverdue = open 非 test 且 dueAt < now-7d 且 disposition ∈ {pending, 空}。
import { businessDayKey } from './businessDay.js';

export const TASK_QUALITY_VERSION = 1;
export const CLOSED_DISPOSITIONS = Object.freeze(['done', 'cancelled', 'ignored', 'archived', 'merged']);
export const TEST_TASK_RE = /(?:回归测试|回归验证|验收|GA\s*26|测试|虚构|GR\s*2|GR2|ttfa1c|链\s*\d+\s*任务|a5be3a|6d05|14d0|一分钟后|A3 verify)/i;
const LONG_OVERDUE_MS = 7 * 86400000;

export function taskTitleOf(task) {
  if (!task || typeof task !== 'object') return '';
  const r = task.result && typeof task.result === 'object' ? task.result : null;
  if (r && typeof r.title === 'string' && r.title.trim()) return r.title.trim();
  if (typeof task.name === 'string' && task.name.trim()) return task.name.trim();
  if (typeof task.title === 'string' && task.title.trim()) return task.title.trim();
  if (typeof task.description === 'string' && task.description.trim()) return task.description.trim();
  return '';
}

// 归一化：去空白/标点/符号；去前导操作词；去尾部「提醒」；小写。
export function normalizeTaskTitle(title) {
  let s = String(title || '').toLowerCase();
  try { s = s.replace(/[\s\p{P}\p{S}]+/gu, ''); } catch (_) { s = s.replace(/[\s\W_]+/g, ''); }
  s = s.replace(/^(?:请?帮我|提醒我|提醒|去|请|麻烦你?)+/u, '');
  s = s.replace(/(?:提醒我|提醒)$/u, '');
  return s;
}

export function isTestTask(task) {
  if (!task || typeof task !== 'object') return false;
  const text = [taskTitleOf(task), task.name, task.description, task.result && task.result.sourceText, task.result && task.result.title]
    .filter((x) => typeof x === 'string').join(' ');
  return TEST_TASK_RE.test(text);
}

export function isOpenTask(task) {
  if (!task || typeof task !== 'object') return false;
  if (task.taskType !== 'plan') return false;
  const d = task.disposition ?? null;
  if (CLOSED_DISPOSITIONS.includes(d)) return false;
  if (task.status === 'canceled') return false;
  return true;
}

function dueMsOf(task) {
  const v = Number(task && task.dueAt);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * @returns 任务卫生报告（纯数据，不含动作）。
 */
export function analyzeTasks(tasks = [], { now = Date.now(), timeZone = 'Asia/Shanghai' } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const plan = (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t === 'object' && t.taskType === 'plan');
  const open = plan.filter(isOpenTask);
  const openIds = new Set(open.map((t) => t.id));

  const byKey = new Map();
  for (const t of open) {
    const title = taskTitleOf(t);
    const key = normalizeTaskTitle(title);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ task: t, title });
  }

  const groups = [];
  const marks = {};
  let seq = 0;
  for (const [key, rows] of byKey) {
    if (rows.length < 2) continue;
    seq += 1;
    const groupId = 'tg-' + seq;
    const dueValues = [...new Set(rows.map((r) => dueMsOf(r.task)).filter((v) => v !== null))];
    const conflict = dueValues.length >= 2;
    const allTest = rows.every((r) => isTestTask(r.task));
    const displayTitle = rows[0].title || key;
    const suggestion = allTest ? 'archive' : conflict ? 'review' : 'merge';
    const reason = allTest
      ? '测试/验收任务同题重复：建议归档（不自动合并/删除）'
      : conflict
        ? '同题不同截止：建议保留一条/合并或忽略（需用户确认，不自动合并）'
        : '同题重复且截止一致：建议合并保留一条（需用户确认）';
    const group = {
      groupId, kind: conflict ? 'conflict' : 'duplicate', key, title: displayTitle,
      taskIds: rows.map((r) => r.task.id),
      count: rows.length,
      dueAts: dueValues.map((ms) => ({ ms, iso: new Date(ms).toISOString(), dayKey: businessDayKey(ms, timeZone) })),
      hasConflictDue: conflict,
      allTest,
      suggestion,
      autoMerge: false,
      reason,
    };
    groups.push(group);
    for (const r of rows) {
      const prev = marks[r.task.id] || {};
      marks[r.task.id] = {
        ...prev,
        groupIds: [...(prev.groupIds || []), groupId],
        duplicate: true,
        conflict: !!(prev.conflict || conflict),
        test: !!(prev.test || isTestTask(r.task)),
        suggestion: prev.suggestion && prev.suggestion !== 'merge' ? prev.suggestion : suggestion,
      };
    }
  }

  const testTasks = plan.filter(isTestTask).map((t) => ({
    taskId: t.id, title: taskTitleOf(t), open: openIds.has(t.id),
    disposition: t.disposition ?? null, suggestion: openIds.has(t.id) ? 'archive' : 'already_closed',
  }));
  const longOverdue = open.filter((t) => {
    if (isTestTask(t)) return false;
    const due = dueMsOf(t);
    if (due === null) return false;
    const d = t.disposition ?? null;
    return (d === null || d === 'pending') && due < nowMs - LONG_OVERDUE_MS;
  }).map((t) => ({
    taskId: t.id, title: taskTitleOf(t), dueAt: dueMsOf(t),
    dueAtIso: new Date(dueMsOf(t)).toISOString(),
    overdueDays: Math.floor((nowMs - dueMsOf(t)) / 86400000),
    suggestion: 'review',
  }));

  // 仅收 open 组进报告；已处理（done/ignored/archived/merged…）自动退出。
  const duplicateGroups = groups.filter((g) => !g.hasConflictDue);
  const conflictGroups = groups.filter((g) => g.hasConflictDue);
  return {
    object: 'task-quality',
    version: TASK_QUALITY_VERSION,
    asOf: new Date(nowMs).toISOString(),
    timeZone,
    counts: {
      totalPlan: plan.length,
      open: open.length,
      pending: open.filter((t) => t.disposition == null || t.disposition === 'pending').length,
      duplicateGroups: duplicateGroups.length,
      conflictGroups: conflictGroups.length,
      groups: groups.length,
      testTasks: testTasks.length,
      testOpen: testTasks.filter((t) => t.open).length,
      longOverdue: longOverdue.length,
    },
    groups,
    duplicateGroups: duplicateGroups.map((g) => g.groupId),
    conflictGroupIds: conflictGroups.map((g) => g.groupId),
    archiveCandidates: testTasks.filter((t) => t.open),
    testTasks,
    longOverdue,
    marks,
    note: '只报告与建议（merge/archive/review）；不自动合并、不删除、不改任务。合并/归档需用户或 lead 决策后走既有写口。',
  };
}

// 给单个任务找标记（tasks list/detail 用）。
export function hygieneMarkOf(report, taskId) {
  if (!report || !taskId) return null;
  const m = report.marks && report.marks[taskId];
  if (!m) return null;
  return {
    duplicate: m.duplicate === true,
    conflict: m.conflict === true,
    test: m.test === true,
    groupIds: m.groupIds || [],
    suggestion: m.suggestion || null,
  };
}

// 对外精简版（列表/看板/批次读口 additive，不含全量 marks 以免响应过大）。
export function hygieneSummary(report) {
  if (!report) return null;
  return {
    version: report.version,
    asOf: report.asOf,
    timeZone: report.timeZone,
    counts: report.counts,
    groups: report.groups,
    archiveCandidates: report.archiveCandidates,
    longOverdue: report.longOverdue,
    note: report.note,
  };
}
