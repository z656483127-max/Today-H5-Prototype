// G1 天级调阈（2026-12-11）【L3 读取/口径】：阈值快照的纯派生 + 生效读口。
// 设计：调阈回路每天按反馈（打扰预算 / 口味 / 时机）算一份阈值快照落库；默认影子（shadow=1）只算不生效，
// TOMORROW_THRESHOLD_APPLY=1 时才把最新 applied 快照给现有读端（interruptBudgetFor）采用。
// 本模块只读 store，不写；写入口在 server/tomorrow/thresholdTune.js。
import { store } from '../store/index.js';

export const THRESHOLD_APPLY_ENV = 'TOMORROW_THRESHOLD_APPLY';
export const THRESHOLD_TUNE_ENV = 'TOMORROW_THRESHOLD_TUNE';
export const DEFAULT_THRESHOLD_TUNE_HOUR = 4;
export const THRESHOLD_TUNE_WINDOW_HOURS = 5;

export function thresholdApplyEnabled(env = process.env) {
  return env[THRESHOLD_APPLY_ENV] === '1';
}

export function thresholdTuneEnabled(env = process.env) {
  return env[THRESHOLD_TUNE_ENV] === '1';
}

/** 本地日历日（进程 TZ=Asia/Shanghai，与 loopWatch.dayKeyOf 同口径的补零版）。 */
export function thresholdDayKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function thresholdTuneHour(env = process.env) {
  const n = Number(env && env.TOMORROW_THRESHOLD_TUNE_HOUR);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : DEFAULT_THRESHOLD_TUNE_HOUR;
}

/** 每天一次：调阈窗口 [hour, hour+5)（3 点前停、5 点起也能补上；窗口外不跑）。 */
export function thresholdWindowOpen(now = Date.now(), env = process.env) {
  const hour = new Date(now).getHours();
  if (!Number.isFinite(hour)) return false;
  const start = thresholdTuneHour(env);
  return hour >= start && hour < start + THRESHOLD_TUNE_WINDOW_HOURS;
}

const intInRange = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
};

/**
 * 反馈 → 阈值快照（纯函数）。数值阈值只来自现有打扰预算档位（不新造评分）：
 *   pushCap / cardsPerBatch 来自 interruptBudget；timing/taste 保存可执行的口径（避开时段、口味偏好）。
 */
export function deriveThresholds({ budget = {}, taste = null, timing = null } = {}) {
  const b = budget && typeof budget === 'object' ? budget : {};
  const t = timing && typeof timing === 'object' ? timing : {};
  const tasteSafe = taste && typeof taste === 'object'
    ? { kinds: taste.kinds && typeof taste.kinds === 'object' ? taste.kinds : null, shapes: taste.shapes && typeof taste.shapes === 'object' ? taste.shapes : null }
    : null;
  return {
    pushCap: intInRange(b.pushCap, 0, 20, 5),
    cardsPerBatch: intInRange(b.cardsPerBatch, 0, 10, 3),
    budgetLevel: typeof b.level === 'string' ? b.level : 'normal',
    timing: {
      avoidBuckets: Array.isArray(t.avoid) ? [...new Set(t.avoid.filter((x) => typeof x === 'string'))].sort() : [],
      leadShift: t.leadShift === 'earlier' || t.leadShift === 'later' ? t.leadShift : null,
      activeBuckets: Array.isArray(t.active) ? [...new Set(t.active.filter((x) => typeof x === 'string'))].sort() : [],
      quietBuckets: Array.isArray(t.quiet) ? [...new Set(t.quiet.filter((x) => typeof x === 'string'))].sort() : [],
    },
    taste: tasteSafe,
  };
}

/**
 * 生效读口：apply 开关打开时，返回该账号最近一份 applied 快照的阈值；否则 null。
 * 读失败/没有快照一律 null（回退到原有打扰预算口径，不阻塞推送与卡片）。
 */
export function appliedBudgetFor(actor, { now = Date.now(), env = process.env, storeImpl = store } = {}) {
  if (!thresholdApplyEnabled(env) || typeof actor !== 'string' || !actor) return null;
  try {
    const row = storeImpl.loopArtifacts.latestAppliedThreshold(actor, { day: thresholdDayKey(now) });
    const t = row && row.thresholds;
    if (!t || typeof t !== 'object') return null;
    const pushCap = intInRange(t.pushCap, 0, 20, null);
    const cardsPerBatch = intInRange(t.cardsPerBatch, 0, 10, null);
    if (pushCap === null || cardsPerBatch === null) return null;
    return {
      level: typeof t.budgetLevel === 'string' ? t.budgetLevel : 'normal',
      pushCap,
      cardsPerBatch,
      source: 'threshold_snapshot',
      snapshotId: row.snapshotId,
      snapshotDay: row.day,
      appliedAt: row.appliedAt || null,
    };
  } catch {
    return null;
  }
}
