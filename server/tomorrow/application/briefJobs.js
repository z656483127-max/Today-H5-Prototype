// 早晚简报定时任务（L4 最小闭环，DSH 2026-12-05）：
//   08:00 早报 / 21:00 晚报（服务器本地时间，server-3803.js 已固定 TZ=Asia/Shanghai）各生成当日简报一次。
// 本模块只做三件事，不复制业务规则：
//   1) 窗口判定（纯函数）：shouldRunMorning / shouldRunEvening —— 只看本地整点小时，60s 轮询可反复调用；
//   2) 生成（复用现有链路）：composeBriefs（任务+身体状态 → 早报/晚报/健康）+ resolveManagedBriefs 偏好门 +
//      selectForm 形态 + storeForOwner 取数，与 GET /api/tomorrow/briefs 的读取口径一致；
//   3) 幂等（store.lastRunDay）：调度状态落 STORE_DATA_DIR/brief-schedule.json，
//      同一天同 actor 同 kind 只生成一次（重复调用 → duplicate:true，不重写、不重复追加）。
// 调度入口 runBriefJobsTick 由部署入口 server-3803.js 调用（默认启用；BRIEF_JOBS=0 关闭，MANAGE_BYPASS=1 兼容）。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { briefDayFormatter, briefDayRange } from '../presentation/dailyBriefs.js';
import { composeBriefs } from './taskBriefs.js';
import { resolveManagedBriefs } from './managedBriefs.js';
import { selectForm } from '../briefForm.js';
import { readDayState } from '../events/state.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { beatLoop } from '../loopHeartbeat.js';
import { runJobSync } from '../kernel/scheduler.js'; // 调度内核：简报 tick 是 content.brief 作业（规则拼装不调模型；只管开关/审计）

export const BRIEF_JOB_KINDS = ['morning', 'evening'];
export const DEFAULT_MORNING_HOUR = 8;
export const DEFAULT_EVENING_HOUR = 21;
export const BRIEF_SCHEDULE_VERSION = 1;

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (value) => typeof value === 'string' && !!value.trim() && value.length <= 200 && !value.includes('\u0000');
const iso = (ms) => new Date(ms).toISOString();

// 调度状态文件：默认与其它 owner store 同目录（STORE_DATA_DIR），测试可用显式路径覆盖。
export function briefSchedulePath(env = process.env) {
  return env.TOMORROW_BRIEF_SCHEDULE_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'brief-schedule.json');
}

// 调度开关（部署入口据此决定是否起 60s 轮询）：默认开；BRIEF_JOBS=0 显式关闭，
// MANAGE_BYPASS=1 保留兼容启用（2026-12-10 稳定性线：此前默认关 + 与 MANAGE_BYPASS 耦合，
// 线上两项都 0 时循环不启动，早晚简报静默不生成为本次修复点）。
export function briefJobsEnabled(env = process.env) {
  if (env.BRIEF_JOBS === '0') return env.MANAGE_BYPASS === '1';
  return true;
}

function hourOf(env, key, fallback) {
  const raw = Number(env && env[key]);
  return Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : fallback;
}

// 纯函数窗口判定：on 小时（默认 08 / 21 点整点小时）→ true；非法时间 → false。
// 用 getHours()（本地时区），与部署入口 new Date() 的时区口径一致。
export function shouldRunMorning(now = Date.now(), { hour = hourOf(process.env, 'TOMORROW_BRIEF_MORNING_HOUR', DEFAULT_MORNING_HOUR) } = {}) {
  const d = new Date(now);
  if (!Number.isFinite(d.getTime())) return false;
  return d.getHours() === hour;
}

export function shouldRunEvening(now = Date.now(), { hour = hourOf(process.env, 'TOMORROW_BRIEF_EVENING_HOUR', DEFAULT_EVENING_HOUR) } = {}) {
  const d = new Date(now);
  if (!Number.isFinite(d.getTime())) return false;
  return d.getHours() === hour;
}

// 本地日历日（调度幂等键用；服务器 TZ 已固定，进程重启后仍按同一天去重）。
function localDayKey(now) {
  const d = new Date(now);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function readSchedule(filePath) {
  try {
    const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (state?.version !== BRIEF_SCHEDULE_VERSION) throw new Error('version');
    if (!state.lastRunDay || typeof state.lastRunDay !== 'object' || Array.isArray(state.lastRunDay)) throw new Error('lastRunDay');
    if (!Array.isArray(state.jobs)) throw new Error('jobs');
    return { ok: true, state };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { ok: true, state: { version: BRIEF_SCHEDULE_VERSION, lastRunDay: {}, jobs: [] } };
    }
    return fail('brief.storage_error', '简报调度状态不可读或已损坏');
  }
}

// 生成一份当日简报（同 actor+kind 同一天只落一份）：
//   ok:false                       → 未生成（参数/存储/偏好错误）
//   ok:true, skipped              → 按偏好或内容为空跳过（不算已运行，窗口内可再试）
//   ok:true, duplicate:true       → 今天已生成过（幂等命中，直接返回上次 job）
//   ok:true, duplicate:false, job → 本次新生成并落盘
export function generateDailyBrief(actor, kind, { now = Date.now(), env = process.env, deps = {} } = {}) {
  if (!validActor(actor)) return fail('brief.invalid_actor', '需要有效账号');
  if (!BRIEF_JOB_KINDS.includes(kind)) return fail('brief.invalid_kind', 'kind 只能是 morning / evening');
  const nowMs = Number(now);
  if (!Number.isFinite(nowMs) || !Number.isFinite(new Date(nowMs).getTime())) {
    return fail('brief.invalid_input', 'now 必须是有效毫秒时间戳');
  }
  let calendar;
  try {
    calendar = briefDayFormatter(env.TOMORROW_BRIEF_TIMEZONE);
  } catch {
    return fail('brief.invalid_time_zone', '简报时区无效');
  }
  const { dayKey, startMs, endMs } = briefDayRange(nowMs, calendar);

  // 偏好门（复用管理端 brief 覆盖）：今日该类简报被关掉 → 不落盘、不占当天幂等位。
  let managed = { enabled: false };
  try {
    managed = deps.resolveManagedBriefs
      ? deps.resolveManagedBriefs(actor, { env, nowMs, trigger: 'scheduled' })
      : resolveManagedBriefs(actor, { env, nowMs, trigger: 'scheduled' });
  } catch {
    return fail('brief.manage_unavailable', '简报管理策略不可用');
  }
  if (managed && managed.ok === false) return fail('brief.manage_unavailable', managed.message || '简报管理策略不可用');
  if (managed && managed.enabled === true && managed.allowed && managed.allowed[kind] === false) {
    return { ok: true, skipped: 'preference_disabled', kind, dayKey };
  }

  // 取数（复用 GET /api/tomorrow/briefs 的读取链；deps 可注入，测试不碰真实存储）。
  let tasks;
  let prefs;
  try {
    const listTasks = deps.listTasks || (() => storeForOwner(actor).tasks.list({ limit: -1 }));
    const listPrefs = deps.listPrefs || (() => storeForOwner(actor).explicitPrefs.listByOwner(actor));
    tasks = listTasks(actor);
    prefs = listPrefs(actor);
  } catch {
    return fail('brief.storage_error', '任务或偏好存储不可用');
  }
  if (!Array.isArray(tasks)) return fail('brief.storage_error', '任务存储不可用');
  let dayState = {};
  try {
    const ds = deps.readDayState
      ? deps.readDayState({ actor, dayKey, range: { startMs, endMs } })
      : readDayState({ actor, fields: ['bodyState'], dayKey, range: { startMs, endMs } });
    dayState = ds && ds.ok && ds.values ? ds.values : {};
  } catch { /* 身体状态读取失败按空处理（简报不因此中断） */ }

  // 生成：composeBriefs + 形态选择，与只读接口同口径；空内容不占幂等位。
  const selection = selectForm({ preference: prefs });
  const composed = composeBriefs({
    tasks,
    dayState,
    nowText: iso(nowMs),
    calendar,
    ...(managed && managed.enabled === true ? { enabled: managed.allowed } : {}),
  });
  const text = typeof composed[kind] === 'string' ? composed[kind].trim() : '';
  if (!text) return { ok: true, skipped: 'no_content', kind, dayKey };

  const filePath = briefSchedulePath(env);
  const day = localDayKey(nowMs);
  const key = actor + '\u0000' + kind;
  try {
    return withFileLock(filePath, () => {
      const current = readSchedule(filePath);
      if (!current.ok) return current;
      const state = current.state;
      if (state.lastRunDay[key] === day) {
        const previous = state.jobs.find((row) => row.actor === actor && row.kind === kind && row.day === day) || null;
        return { ok: true, duplicate: true, kind, dayKey, job: previous };
      }
      const job = {
        actor,
        kind,
        day,
        dayKey,
        text,
        ...(kind === 'morning' && composed.health ? { health: composed.health } : {}),
        form: selection.form,
        formReason: selection.reason,
        preferenceBasis: selection.basis,
        generatedAt: iso(nowMs),
        runId: 'brief-job-' + randomUUID(),
      };
      const written = persistStateAtomic(filePath, {
        version: BRIEF_SCHEDULE_VERSION,
        lastRunDay: { ...state.lastRunDay, [key]: day },
        jobs: [...state.jobs, job],
      });
      if (!written || written.ok !== true) return fail('brief.storage_error', '简报调度状态写入失败');
      return { ok: true, duplicate: false, kind, dayKey, job };
    }, { waitMs: 2000 });
  } catch (error) {
    return fail(error.code === 'EEXIST' ? 'brief.busy' : 'brief.storage_error',
      error.code === 'EEXIST' ? '简报调度状态正忙，请稍后重试' : '简报调度状态写入失败：' + ((error && error.message) || error));
  }
}

// 轮询入口：判断窗口 → 对 actors 逐人生成。窗口外直接 skipped（不读不写），
// 当天已生成过的 actor 由 generateDailyBrief 的 store.lastRunDay 幂等命中。
function runBriefJobsTickCore({ now = Date.now(), env = process.env, actors = [], deps = {} } = {}) {
  const kind = shouldRunMorning(now, { hour: hourOf(env, 'TOMORROW_BRIEF_MORNING_HOUR', DEFAULT_MORNING_HOUR) })
    ? 'morning'
    : shouldRunEvening(now, { hour: hourOf(env, 'TOMORROW_BRIEF_EVENING_HOUR', DEFAULT_EVENING_HOUR) })
      ? 'evening'
      : null;
  if (!kind) return { ok: true, kind: null, skipped: 'out_of_window', results: [] };
  const list = (Array.isArray(actors) ? actors : []).filter((actor) => typeof actor === 'string' && actor.trim());
  const results = list.map((actor) => generateDailyBrief(actor, kind, { now, env, deps }));
  return {
    ok: true,
    kind,
    dayKey: localDayKey(now),
    generated: results.filter((row) => row.ok && row.duplicate === false).length,
    duplicates: results.filter((row) => row.ok && row.duplicate === true).length,
    skipped: results.filter((row) => row.ok && row.skipped).length,
    failed: results.filter((row) => row.ok === false).length,
    results,
  };
}

// L1 回路心跳（cc 2026-12-06）：定时器每轮都打点（含窗口外跳过），连败可见。
export function runBriefJobsTick(...args) {
  let out;
  try { out = runJobSync('content.brief', { trigger: 'timer' }, () => runBriefJobsTickCore(...args)); }
  catch (error) { beatLoop('brief_jobs', { ok: false, note: String(error && error.message || error) }); throw error; }
  beatLoop('brief_jobs', { ok: !out || out.ok !== false, note: out && (out.skipped || out.error || out.kind || out.slot) ? String(out.skipped || out.error || out.kind || out.slot) : '' });
  return out;
}

