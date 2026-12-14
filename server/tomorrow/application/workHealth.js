// 工作域只读观测（P0-6 内测运维，2026-12-14）【L4】：给 /api/health?detail=1 的 `work` 子段供数。
// 口径：全 owner 聚合、只读、不初始化任何存储、不写盘；任一来源缺失/损坏/不可读一律回 0，绝不抛错影响 health 200。
// 不缓存（运维观测要实时）；每次只做一次 O(文件大小) 读取 —— detail=1 要登录，非公开探针高频路径。
import fs from 'node:fs';
import path from 'node:path';
import { expandOccurrences } from '../calendar/rrule.js';
import { notificationStats } from '../workDeliveryStore.js';

export const WORK_HEALTH_WINDOW_MS = 86_400_000; // 未来 24h（eventsDue / routinesDue 的观察窗）

function dataDirOf(env) {
  return (env && env.STORE_DATA_DIR) || path.join(process.cwd(), 'data');
}

// 读 JSON：不存在 / 损坏 / 形状不对 → null（调用方按 0 处理，不猜数）。
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function nonNegInt(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

// 日程：读主库 app.sqlite 的 tomorrow_schedule_events（只读连接；文件/表不存在 → 0）。
//   events      = 未软删（deleted_at IS NULL）的日程总数（全 owner）
//   eventsDue   = 上述日程中，在 [now, now+24h) 内至少有一次发生（含已开始未结束）的日程数；
//                 重复日程与 rangeFor 同一套 expandOccurrences 展开（fromMs=now, toMs=now+24h）。
function readSchedule(env, now) {
  let rows = [];
  try {
    const file = path.join(dataDirOf(env), 'app.sqlite');
    if (!fs.statSync(file).isFile()) return { events: 0, eventsDue: 0 };
    const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tomorrow_schedule_events'").get();
      if (!table) return { events: 0, eventsDue: 0 };
      rows = db.prepare('SELECT start_at, end_at, all_day, repeat_rule FROM tomorrow_schedule_events WHERE deleted_at IS NULL').all();
    } finally {
      try { db.close(); } catch { /* 关闭失败不影响观测结果 */ }
    }
  } catch {
    return { events: 0, eventsDue: 0 };
  }
  let eventsDue = 0;
  const fromMs = now;
  const toMs = now + WORK_HEALTH_WINDOW_MS;
  for (const row of Array.isArray(rows) ? rows : []) {
    try {
      const start = Date.parse(row && row.start_at);
      const rawEnd = row && row.end_at ? Date.parse(row.end_at) : null;
      const end = Number.isFinite(rawEnd) && rawEnd >= start ? rawEnd : null;
      const expanded = expandOccurrences(
        { start, end, allDay: !!(row && row.all_day === 1), repeat: (row && row.repeat_rule) || null },
        { fromMs, toMs, limit: 1 },
      );
      if (expanded.occurrences.length > 0) eventsDue += 1;
    } catch { /* 单行坏数据跳过，不拖垮整段观测 */ }
  }
  return { events: rows.length, eventsDue: nonNegInt(eventsDue) };
}

// 例程：routines.json（{routines:[...]}）
//   routines    = 全部例程行数（含停用）
//   routinesDue = enabled 且 nextRunAt 可解析、nextRunAt <= now+24h 的例程数（含已到期尚未被 tick 推进的积压）
function readRoutines(env, now) {
  const file = (env && env.TOMORROW_ROUTINES_PATH) || path.join(dataDirOf(env), 'routines.json');
  const state = readJson(file);
  if (!state || !Array.isArray(state.routines)) return { routines: 0, routinesDue: 0 };
  let due = 0;
  for (const row of state.routines) {
    try {
      if (!row || row.enabled !== true) continue;
      const at = Date.parse(row.nextRunAt);
      if (Number.isFinite(at) && at <= now + WORK_HEALTH_WINDOW_MS) due += 1;
    } catch { /* 单行坏数据跳过 */ }
  }
  return { routines: state.routines.length, routinesDue: nonNegInt(due) };
}

// 产物登记表：work-artifacts.json（{items:[...]}）items 总数（全 owner 聚合）。
function readArtifacts(env) {
  const file = (env && env.TOMORROW_WORK_ARTIFACTS_PATH) || path.join(dataDirOf(env), 'work-artifacts.json');
  const state = readJson(file);
  return state && Array.isArray(state.items) ? state.items.length : 0;
}

// 到点提醒投递记录：走 workDeliveryStore 的观测读口 notificationStats（<data>/work-notifications.json；遵循
// TOMORROW_WORK_NOTIFICATIONS_PATH；读不到内部按空 → 0）。若读口暂不可用再退回直接读同一 JSON（fail-open 到 0）。
//   reminderDeliveries       = items 总条数（没有该文件 / 形状不对 → 0）
//   reminderDeliveryFailures = items 中 failed===true 的条数（与 notificationStats.failCount 同口径；当前正常投递条目无该字段 → 0）
function readNotifications(env) {
  try {
    const stats = notificationStats(env);
    if (stats && Number.isFinite(Number(stats.total))) {
      return { reminderDeliveries: nonNegInt(Number(stats.total)), reminderDeliveryFailures: nonNegInt(Number(stats.failCount)) };
    }
  } catch { /* 退回直接读文件 */ }
  const file = (env && env.TOMORROW_WORK_NOTIFICATIONS_PATH) || path.join(dataDirOf(env), 'work-notifications.json');
  const state = readJson(file);
  const items = state && Array.isArray(state.items) ? state.items : [];
  let failures = 0;
  for (const item of items) {
    try {
      if (!item || typeof item !== 'object') continue;
      if (item.failed === true) failures += 1;
    } catch { /* 单条坏数据跳过 */ }
  }
  return { reminderDeliveries: items.length, reminderDeliveryFailures: nonNegInt(failures) };
}

// 模型错误：usage.json 的事件没有成败字段（只有 token/费用），因此以运行账 run-ledger（旧单文件 + 分片目录）为准：
// 统计 ok===false 且 code 或 name 命中 /model|provider|llm|upstream/i 的步骤数；同一 actor+runId+步骤序号 去重。
// 无账本 / 无明细 / 读不到 → 0；坏文件跳过。
const MODEL_ERROR_RE = /model|provider|llm|upstream/i;
function readModelErrors(env) {
  const ledger = (env && env.TOMORROW_RUN_LEDGER_PATH) || path.join(dataDirOf(env), 'run-ledger.json');
  const sources = [ledger];
  try {
    for (const name of fs.readdirSync(ledger + '.d')) {
      if (name.endsWith('.json')) sources.push(path.join(ledger + '.d', name));
    }
  } catch { /* 没有分片目录：只读旧单文件 */ }
  const seen = new Set();
  let errors = 0;
  for (const file of sources) {
    const state = readJson(file);
    if (!state || !Array.isArray(state.runs)) continue;
    for (const run of state.runs) {
      if (!run || !Array.isArray(run.steps)) continue;
      const actor = typeof run.actor === 'string' ? run.actor : '';
      const runId = typeof run.runId === 'string' ? run.runId : '';
      for (let i = 0; i < run.steps.length; i += 1) {
        const step = run.steps[i];
        if (!step || step.ok !== false) continue;
        const label = String(step.code || '') + ' ' + String(step.name || '');
        if (!MODEL_ERROR_RE.test(label)) continue;
        const ordinal = step.n ?? ('i' + i);
        const key = actor + '\u0000' + runId + '\u0000' + ordinal;
        if (seen.has(key)) continue;
        seen.add(key);
        errors += 1;
      }
    }
  }
  return nonNegInt(errors);
}

// 待确认记忆抽取积压：extract-pending.json（{pending:[...]}）pending 总条数（全 owner 聚合）。
function readPendingExtraction(env) {
  const file = (env && env.TOMORROW_EXTRACT_PATH) || path.join(dataDirOf(env), 'extract-pending.json');
  const state = readJson(file);
  return state && Array.isArray(state.pending) ? state.pending.length : 0;
}

/**
 * 工作域观测快照（全 owner 聚合、只读、fail-open 到 0）。
 * 返回字段固定为 9 个数值（见 docs/plan/2026-12-14-内测运维-第二轮.md「health work 口径」）。
 */
const ZERO_WORK_HEALTH = Object.freeze({
  events: 0, eventsDue: 0, routines: 0, routinesDue: 0, artifacts: 0,
  reminderDeliveries: 0, reminderDeliveryFailures: 0, modelErrors: 0, pendingExtraction: 0,
});

export function workHealthSnapshot({ env = process.env, now = Date.now() } = {}) {
  try {
    const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const schedule = readSchedule(env, at);
    const routines = readRoutines(env, at);
    const notifications = readNotifications(env);
    return {
      events: nonNegInt(schedule.events),
      eventsDue: nonNegInt(schedule.eventsDue),
      routines: nonNegInt(routines.routines),
      routinesDue: nonNegInt(routines.routinesDue),
      artifacts: nonNegInt(readArtifacts(env)),
      reminderDeliveries: nonNegInt(notifications.reminderDeliveries),
      reminderDeliveryFailures: nonNegInt(notifications.reminderDeliveryFailures),
      modelErrors: readModelErrors(env),
      pendingExtraction: nonNegInt(readPendingExtraction(env)),
    };
  } catch {
    // 最后一道保险：任何未预期异常都回全 0，绝不影响 /api/health 的 200。
    return { ...ZERO_WORK_HEALTH };
  }
}

export default { workHealthSnapshot };
