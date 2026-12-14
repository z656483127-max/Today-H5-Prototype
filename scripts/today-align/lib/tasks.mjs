// Today-Align v1 · task hygiene analysis (shared by signals + audit + tests)
import { isOpenTask, isTestTitle, normalizeTaskTitle, taskTitle, clip } from './common.mjs';

export const OVERDUE_MS = 7 * 24 * 60 * 60 * 1000;
export const PENDING_LIKE = new Set(['pending', '', 'null', 'undefined']);

// 与产品 server/tomorrow/taskQuality.js 的 TEST_TASK_RE / isTestTask 同口径（标题 + name + description + result.sourceText + result.title）。
// 只按标题判定会漏掉「开会」desc=会议主题是GA26界面测试 / 「行动清单（4 项）」desc=…一分钟后提醒我… 这类测试任务 → 假绿。
export const PRODUCT_TEST_TASK_RE = /(?:回归测试|回归验证|验收|GA\s*26|测试|虚构|GR\s*2|GR2|ttfa1c|链\s*\d+\s*任务|a5be3a|6d05|14d0|一分钟后|A3 verify)/i;

export function isTestTaskLike(task) {
  if (!task || typeof task !== 'object') return false;
  const r = task.result && typeof task.result === 'object' ? task.result : null;
  const text = [taskTitle(task), task.name, task.description, r && r.sourceText, r && r.title]
    .filter((x) => typeof x === 'string').join(' ');
  return PRODUCT_TEST_TASK_RE.test(text);
}

export function testTaskText(task) {
  if (!task || typeof task !== 'object') return '';
  const r = task.result && typeof task.result === 'object' ? task.result : null;
  return [taskTitle(task), task.name, task.description, r && r.sourceText, r && r.title].filter((x) => typeof x === 'string').join(' ');
}

export function isPendingLike(t) {
  const d = t && t.disposition != null ? String(t.disposition) : '';
  return d === '' || d === 'pending';
}

// 任务卫生：重复组 / 同题冲突截止组 / 测试·seed / 长期逾期。
// open 口径：status 非 canceled、disposition 非 done/cancelled/ignored/archived/merged/completed、boardStatus 非 done、无 completedAt。
// opts.isTestTask：audit 传入产品 taskQuality.isTestTask 时直接复用；默认与产品同口径的 isTestTaskLike（标题+描述+result.sourceText）。
export function analyzeTasks(tasks, nowMs, opts = {}) {
  const all = Array.isArray(tasks) ? tasks : [];
  const open = all.filter(isOpenTask);
  const annotated = new Map();
  for (const t of all) annotated.set(t.id, { duplicate: false, conflict: false, testOrSeed: false, overdue: false, duplicateGroup: null, conflictGroup: null });

  const isTest = typeof opts.isTestTask === 'function' ? (t) => { try { return opts.isTestTask(t) === true; } catch { return isTestTaskLike(t); } } : isTestTaskLike;
  const testTasks = open.filter((t) => isTest(t));
  const nonTestOpen = open.filter((t) => !isTest(t));
  for (const t of testTasks) annotated.get(t.id).testOrSeed = true;

  const groups = new Map();
  for (const t of nonTestOpen) {
    const key = normalizeTaskTitle(taskTitle(t));
    if (!key || key.length < 2) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const duplicateGroups = [];
  const conflictGroups = [];
  for (const [key, items] of groups) {
    if (items.length < 2) continue;
    const titles = [...new Set(items.map(taskTitle))];
    const dueValues = [...new Set(items.map((t) => t.dueAt).filter((v) => v != null && Number.isFinite(Number(v))).map(Number))];
    const g = {
      key, title: titles[0] || key, titles,
      taskIds: items.map((t) => t.id),
      dueAts: items.map((t) => t.dueAt),
      count: items.length,
      conflict: dueValues.length >= 2,
      suggestion: dueValues.length >= 2 ? 'needs_review: 同题不同截止 — 保留/合并/标 ignored 由用户确认' : 'merge_or_ignore: 保留一条，其余归档/忽略',
    };
    duplicateGroups.push(g);
    for (const t of items) {
      const a = annotated.get(t.id);
      a.duplicate = true;
      a.duplicateGroup = g.key;
      a.conflict = g.conflict;
      a.conflictGroup = g.conflict ? g.key : null;
    }
    if (g.conflict) conflictGroups.push(g);
  }

  const overdueGroups = [];
  const overdue = nonTestOpen.filter((t) => t.dueAt != null && Number.isFinite(Number(t.dueAt)) && Number(t.dueAt) < nowMs - OVERDUE_MS && isPendingLike(t));
  if (overdue.length) {
    overdueGroups.push({
      key: 'long_overdue',
      count: overdue.length,
      taskIds: overdue.map((t) => t.id),
      titles: overdue.slice(0, 20).map((t) => clip(taskTitle(t), 30)),
      suggestion: 'archive_or_ignore: 长期逾期（>7 天）且未处置，请归档/忽略或重新约定时间',
    });
    for (const t of overdue) annotated.get(t.id).overdue = true;
  }

  // 稳定排序：dueAt asc (null 最后), id
  const openSorted = [...open].sort((a, b) => {
    const da = a.dueAt == null ? Infinity : Number(a.dueAt);
    const db = b.dueAt == null ? Infinity : Number(b.dueAt);
    if (da !== db) return da - db;
    return String(a.id).localeCompare(String(b.id));
  });
  const dueSorted = [...nonTestOpen]
    .filter((t) => t.dueAt != null && Number.isFinite(Number(t.dueAt)))
    .sort((a, b) => Number(a.dueAt) - Number(b.dueAt));

  return {
    all, open: openSorted, openCount: open.length,
    testTasks, nonTestOpen,
    duplicateGroups: duplicateGroups.sort((a, b) => a.key.localeCompare(b.key)),
    conflictGroups: conflictGroups.sort((a, b) => a.key.localeCompare(b.key)),
    overdueGroups,
    overdueCount: overdue.length,
    annotated,
    dueSorted,
  };
}

export function taskView(t, analysis) {
  const a = analysis.annotated.get(t.id) || {};
  return {
    id: t.id,
    title: taskTitle(t),
    status: t.status,
    disposition: t.disposition,
    dueAt: t.dueAt,
    dueIso: t.dueAt != null ? new Date(Number(t.dueAt)).toISOString() : null,
    createdAt: t.createdAt,
    completedAt: t.completedAt,
    projectId: t.projectId,
    sourceKind: t.sourceKind,
    testOrSeed: !!a.testOrSeed,
    duplicate: !!a.duplicate,
    duplicateGroup: a.duplicateGroup || null,
    conflict: !!a.conflict,
    conflictGroup: a.conflictGroup || null,
    overdue: !!a.overdue,
  };
}
