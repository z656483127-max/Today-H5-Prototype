// pushJudge.js —— 推送接 L1 判断层（judge/decide）的观察期读取模型 + 影子日志。
//
// 背景（2026-12-07 · DSH 第 3 周 M1 影子模式）：
//   真实推送路径（pushGuardian.guardianTick）此前只走自有规则（每日上限/打扰拦截/间隔/defer9/
//   snooze/dedup）与 brakePolicy 的 judgeSpeakForSend（软约束 gate + 到期豁免 + 可选模型），
//   没有经过 judge/decide.js 的 J1 四态裁决（give_now/give_brief/later/skip）。
//   观察期（PUSH_JUDGE_DRYRUN 默认开）先把候选逐条送进 decideTask，把「推 / 不推 + reasonCode」
//   追加到 C:\todaycap\push-dryrun\<本地日期>.jsonl，但不 claim 也不投递，用于积累与 Today 9 态的一致率。
//
// 职责边界：
//   1) 开关解析（默认开，值 0/false/off/no 关闭；未知值按开处理——观察期宁可不推，不能误推）；
//   2) 影子日志路径与追加/去重读取（JSONL，一行一条；写失败不抛，返回错误给调用方如实上报）；
//   3) 单条任务的 L1 判断：buildPushJudgeContext（只读一次上下文）+ decideTask → 推/不推 + reasonCode。
//
// 推/不推口径（Today 9 态里推送路径可达的 5 态）：
//   keep / reform → push（reform 仍投递，只改形态；Today: give_brief → push_reform）
//   defer        → deferred_dnd（不是不发，是改时间发）
//   drop         → 用户约束来源（user_*/suppressed/feedback_*/muted）→ suppressed；
//                  判断层自己判不值得给 → no_delivery
//   静音/禁提（decideTask 返回 null）→ suppressed（reasonCode=MUTED）
//   pending / quarantined / canceled / not_run 是运维态，判断层不产生，观察记录也不伪造（unknown = 判断不可得）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storeForOwner } from '../authn/ownerStore.js';
import { readDayState } from '../events/state.js';
import { localDayKey } from '../events/identity.js';
import { readUnifiedCalendarEntries } from '../../store/calendarEntries.js';
import { readPushContext } from './pushInputs.js';
import { buildDecideContext, decideTask } from '../judge/decide.js';
import { dayStateToJudge } from '../judge/dayStateInput.js';
import { readInfoCandidates } from './infoCandidates.js';

export const PUSH_JUDGE_DRYRUN_ENV = 'PUSH_JUDGE_DRYRUN';
export const PUSH_JUDGE_DRYRUN_DIR_ENV = 'PUSH_JUDGE_DRYRUN_DIR';
export const PUSH_DRYRUN_DEFAULT_DIR = 'C:\\todaycap\\push-dryrun';
export const PUSH_DRYRUN_LOG_VERSION = 1;
// P0-2：非任务候选（记忆/关系/日历/情绪）的观察记录用独立 kind，不混入任务 DryRun 报表。
export const PUSH_INFO_DRYRUN_KIND = 'push_info_dry_run';

// 推送路径可达的 Today 9 态子集（其余 4 态是运维态：pending/quarantined/canceled/not_run → unknown 兜底）。
export const PUSH_REACHABLE_DELIVERY_STATES = Object.freeze(['push', 'no_delivery', 'deferred_dnd', 'suppressed']);

const DRY_RUN_OFF = /^(?:0|false|off|no)$/i;
const DRY_RUN_ON = new Set(['1', 'true', 'on', 'yes']);

// 观察期开关：**默认开**。未设置 / 空串 / 未知值 → 观察期（只记录不推）；
// 显式 0/false/off/no → 关（走原真推路径）。未知值按开处理是安全侧：
// 观察期最坏情况是少推一条，误读开关的代价是打扰用户。
export function pushJudgeDryRunEnabled(env = process.env) {
  const raw = env ? env[PUSH_JUDGE_DRYRUN_ENV] : undefined;
  if (raw === undefined || raw === null) return true;
  const value = String(raw).trim();
  if (!value) return true;
  if (DRY_RUN_OFF.test(value)) return false;
  if (DRY_RUN_ON.has(value.toLowerCase())) return true;
  return true;
}

// 影子日志目录：默认 C:\todaycap\push-dryrun；测试/排障可用 PUSH_JUDGE_DRYRUN_DIR 覆盖。
// 非 Windows 主机（CI/容器只读测试）落到系统临时目录的同名目录，避免写死 C: 盘。
export function pushDryRunDir(env = process.env) {
  const raw = env ? env[PUSH_JUDGE_DRYRUN_DIR_ENV] : undefined;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return process.platform === 'win32' ? PUSH_DRYRUN_DEFAULT_DIR : path.join(os.tmpdir(), 'todaycap', 'push-dryrun');
}

// 按本地日历日分文件：<dir>\<YYYY-MM-DD>.jsonl（与事件记录同一 localDayKey 口径）。
export function pushDryRunLogPath({ env = process.env, nowMs = Date.now() } = {}) {
  return path.join(pushDryRunDir(env), localDayKey(nowMs) + '.jsonl');
}

const text = (value, max) => String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

// 追加一行 JSONL；任何写失败都收敛成 {ok:false}（观察期不能因为日志坏了影响 tick 主链）。
export function appendPushDryRunRecord({ env = process.env, nowMs = Date.now(), record } = {}) {
  let file = null;
  try {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return { ok: false, path: null, error: 'record must be an object' };
    file = pushDryRunLogPath({ env, nowMs });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
    return { ok: true, path: file };
  } catch (error) {
    return { ok: false, path: file, error: String((error && error.message) || error) };
  }
}

// 读当天已记录的候选（用于同一天同一任务的观察去重：dry-run 不 claim 投递额度，
// 若每个 5 分钟 tick 都重复记同一候选，一致率分母会被同一件事刷权重）。
// 损坏行计入 corrupt 但不阻断（日志只用于观察报表）。
export function readPushDryRunSeen({ env = process.env, nowMs = Date.now(), actor } = {}) {
  let raw;
  try { raw = fs.readFileSync(pushDryRunLogPath({ env, nowMs }), 'utf8'); }
  catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, keys: new Set(), corrupt: 0 };
    return { ok: false, keys: new Set(), corrupt: 0, error: String((error && error.message) || error) };
  }
  const keys = new Set();
  let corrupt = 0;
  for (const line of String(raw).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try { row = JSON.parse(trimmed); } catch { corrupt += 1; continue; }
    // P0-2：非任务候选（记忆/关系/日历/情绪）的观察记录也按 actor+candidateId 去重。
    if (row && row.kind === PUSH_INFO_DRYRUN_KIND && typeof row.actor === 'string' && typeof row.candidateId === 'string') {
      if (typeof actor === 'string' && actor && row.actor !== actor) continue;
      keys.add('info\u0000' + row.actor + '\u0000' + row.candidateId);
      continue;
    }
    if (!row || row.kind !== 'push_dry_run' || typeof row.actor !== 'string' || typeof row.taskId !== 'string') continue;
    if (typeof actor === 'string' && actor && row.actor !== actor) continue;
    keys.add(row.actor + '\u0000' + row.taskId);
  }
  return { ok: true, keys, corrupt };
}

// 推/不推映射（纯函数，供单测）。输入 decideTask 的条目；null = 静音/禁提（不产生条目）。
export function pushStateOf(item) {
  if (!item || typeof item !== 'object') return 'suppressed';
  if (item.suppressed === true) return 'suppressed';
  const judgment = item.judgment && typeof item.judgment === 'object' ? item.judgment : {};
  const verdict = typeof judgment.verdict === 'string' ? judgment.verdict : '';
  const code = typeof judgment.code === 'string' ? judgment.code : '';
  if (verdict === 'keep' || verdict === 'reform') return 'push';
  if (verdict === 'defer') return 'deferred_dnd';
  if (verdict === 'drop') return /^(?:user_|suppress|feedback_|muted)/i.test(code) ? 'suppressed' : 'no_delivery';
  return 'unknown';
}

// 只读构造 decideTask 需要的上下文（与 feed 同源：反馈快照/屏蔽规则/场景/日历/日状态偏好）。
// 与 feed 的差异：不注入 relationAdvice —— 它只把 keep 降为 reform（仍投递），不影响推/不推，
// 观察期不额外读关系图，减少一次存储读失败面。
export function buildPushJudgeContext({ actor, now = Date.now(), env = process.env } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'push_judge.actor_required', message: 'actor required' };
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  let pushCtx;
  try { pushCtx = readPushContext(actor, nowMs); }
  catch (error) { return { ok: false, code: 'push_judge.storage_error', message: '无法读取推送判断依据：' + String((error && error.message) || error) }; }
  if (!pushCtx || !pushCtx.ok) {
    return { ok: false, code: (pushCtx && pushCtx.code) || 'push_judge.storage_error', message: (pushCtx && pushCtx.message) || '无法读取推送判断依据' };
  }
  let allTasks;
  try { allTasks = storeForOwner(actor).tasks.list({ limit: -1 }); }
  catch (error) { return { ok: false, code: 'push_judge.storage_error', message: '无法读取任务：' + String((error && error.message) || error) }; }
  let prefs = [];
  try { prefs = storeForOwner(actor).explicitPrefs.listByOwner(actor) || []; } catch { prefs = []; }
  // task-125：推送判断的 dayLoad 与 /api/tomorrow/calendar、建议、feed 同源（SQLite 正式日程 + 旧 calendar.json 兼容条目）。
  let calendarEntries = [];
  try { calendarEntries = readUnifiedCalendarEntries(actor, { now: nowMs }) || []; } catch { calendarEntries = []; }
  let stateHints = {};
  try {
    const ds = readDayState({ actor, fields: ['relationRecent', 'mood', 'bodyState', 'interrupted'] });
    if (ds && ds.ok) stateHints = dayStateToJudge({ dayStateValues: ds.values, existing: {} });
  } catch { stateHints = {}; }
  try {
    const base = pushCtx.ctx || {};
    const ctx = buildDecideContext({
      actor, tasks: Array.isArray(allTasks) ? allTasks : [], prefs, fbSnapshot: base.fbS,
      suppressionRules: base.suppressionRules, scene: pushCtx.scene, header: {}, stateHints,
      calendarEntries: Array.isArray(calendarEntries) ? calendarEntries : [], now: nowMs, env,
    });
    return { ok: true, ctx };
  } catch (error) {
    return { ok: false, code: 'push_judge.context_error', message: '判断上下文构建失败：' + String((error && error.message) || error) };
  }
}

// 单条任务的 L1 判断（纯读）：返回推/不推 + reasonCode + 四态裁决明细。
export function judgePushCandidate({ ctx, task } = {}) {
  if (!ctx || typeof ctx !== 'object' || !task || typeof task !== 'object' || typeof task.id !== 'string') {
    return { ok: false, code: 'push_judge.input_unavailable', message: '判断上下文或任务不可用' };
  }
  let item;
  try { item = decideTask(task, ctx); }
  catch (error) { return { ok: false, code: 'push_judge.error', message: '判断失败：' + String((error && error.message) || error) }; }
  if (item === null || item === undefined) {
    return { ok: true, muted: true, verdict: 'drop', decision: 'skip', form: null, code: 'MUTED',
      reason: '用户已静音/禁提这条任务', suppressed: true, params: null, tags: null,
      pushState: 'suppressed', wouldPush: false };
  }
  const judgment = item.judgment && typeof item.judgment === 'object' ? item.judgment : {};
  const pushState = pushStateOf(item);
  const importance = typeof judgment.importance === 'string' ? judgment.importance : null;
  const params = judgment.params && typeof judgment.params === 'object'
    ? { capacity: judgment.params.capacity, context: judgment.params.context, relation: judgment.params.relation, timing: judgment.params.timing, source: judgment.params.source || null }
    : null;
  const tags = judgment.tags && typeof judgment.tags === 'object'
    ? { imp: judgment.tags.imp, cap: judgment.tags.cap, ctx: judgment.tags.ctx, rel: judgment.tags.rel }
    : null;
  return {
    ok: true,
    muted: false,
    verdict: String(judgment.verdict || ''),
    decision: String(item.decision || ''),
    form: judgment.form === undefined || judgment.form === null ? null : String(judgment.form),
    code: String(judgment.code || ''),
    importance,
    reason: text(item.reason, 400),
    suppressed: item.suppressed === true,
    params,
    tags,
    pushState,
    wouldPush: pushState === 'push',
  };
}

// 组装一条影子记录（字段固定，便于 M2 报表按 kind 过滤/按 actor+taskId 去重）。
export function buildPushDryRunRecord({ actor, nowMs = Date.now(), taskId, taskName, dueAt, dueEntry = false, judge = null, judgeError = null, pipeline = null } = {}) {
  const pushState = judge && judge.ok ? judge.pushState : 'unknown';
  // null/undefined/'' 不能经 Number() 变成 0；只有真实有限时间戳才落 dueAt。
  const rawDue = dueAt === null || dueAt === undefined || dueAt === '' ? NaN : Number(dueAt);
  return {
    v: PUSH_DRYRUN_LOG_VERSION,
    kind: 'push_dry_run',
    mode: 'judge_dryrun',
    at: new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()).toISOString(),
    day: localDayKey(nowMs),
    actor: String(actor || ''),
    taskId: String(taskId || ''),
    taskName: text(taskName, 120),
    dueAt: Number.isFinite(rawDue) ? rawDue : null,
    dueEntry: dueEntry === true,
    wouldPush: pushState === 'push',
    pushState,
    reasonCode: judge && judge.ok ? String(judge.code || '') : String((judgeError && judgeError.code) || 'JUDGE_UNAVAILABLE'),
    reason: judge && judge.ok ? String(judge.reason || '') : String((judgeError && judgeError.message) || ''),
    judge: judge && judge.ok ? {
      verdict: judge.verdict, decision: judge.decision, form: judge.form,
      code: judge.code, suppressed: judge.suppressed === true, muted: judge.muted === true,
      params: judge.params, tags: judge.tags,
    } : null,
    judgeError: judge && judge.ok ? null : (judgeError || null),
    pipeline: pipeline || null,
  };
}

// ---------------- P0-2：非任务候选（记忆/关系/日历/情绪）进推送「该不该推」判断 ----------------
// 只做观察期（PUSH_JUDGE_DRYRUN 默认开）：复用 feed 同一候选面与同一 judge4 参数链，把
// 推/不推 + reasonCode 写进影子日志；真实投递仍只走任务链（非任务推送需另立通道，本轮不做，见报告）。
export function judgeInfoPushCandidates({ actor, ctx, now = Date.now(), limit = 20 } = {}) {
  if (!ctx || typeof ctx !== 'object') return { ok: false, code: 'push_judge.context_unavailable', items: [] };
  const read = readInfoCandidates({ actor, ctx, now });
  if (!read.ok) return { ...read, items: [] };
  return { ok: true, items: read.items.slice(0, limit), counts: read.counts, sources: read.sources };
}

export function buildPushInfoDryRunRecord({ actor, nowMs = Date.now(), candidate } = {}) {
  const item = candidate && typeof candidate === 'object' ? candidate : {};
  const judgment = item.judgment && typeof item.judgment === 'object' ? item.judgment : {};
  const pushState = pushStateOf({ decision: item.decision, judgment });
  return {
    v: PUSH_DRYRUN_LOG_VERSION,
    kind: PUSH_INFO_DRYRUN_KIND,
    mode: 'judge_dryrun',
    at: new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()).toISOString(),
    day: localDayKey(nowMs),
    actor: String(actor || ''),
    candidateId: String(item.id || ''),
    source: String(item.source || ''),
    title: text(item.title, 120),
    decision: String(item.decision || ''),
    pushState,
    wouldPush: pushState === 'push',
    reasonCode: String(judgment.code || ''),
    reason: text(item.reason, 400),
    judge: {
      verdict: String(judgment.verdict || ''),
      decision: String(judgment.decision || item.decision || ''),
      form: judgment.form === undefined || judgment.form === null ? null : String(judgment.form),
      params: judgment.params || null,
      tags: judgment.tags || null,
    },
  };
}

// 一条 tick 汇总记录（心跳/打扰计数口径；一致率只按 kind=push_dry_run 的行算）。
// routeMode/dueChannel 显式标注到点通道覆盖口径（风险 d，cc/DSH T1 2026-12-07 报告）：
//   routed（TOMORROW_CANDIDATE_PIPELINE_ENABLED=1）时 pushGuardian 里 due=[]，到点判据整体旁路——
//   观察期数据必须能区分"这一时段根本没看到到点候选"，否则 M2 会把到点提醒的缺席误算成判断层不给。
const CHANNEL_OF_ROUTE = Object.freeze({
  legacy: 'merged_due_push_targets',
  routed: 'bypassed_by_candidate_pipeline',
});

export function buildPushDryRunTickRecord({ actor, nowMs = Date.now(), gate = null, entries = 0, held = 0, deduped = 0, decisions = {}, logged = 0, dedupedObservations = 0, writeErrors = 0, logPath = null, judgeContextError = null, routeMode = 'legacy', info = null } = {}) {
  const mode = routeMode === 'routed' ? 'routed' : 'legacy';
  return {
    v: PUSH_DRYRUN_LOG_VERSION,
    kind: 'push_dry_run_tick',
    mode: 'judge_dryrun',
    at: new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()).toISOString(),
    day: localDayKey(nowMs),
    actor: String(actor || ''),
    routeMode: mode,
    dueChannel: CHANNEL_OF_ROUTE[mode],
    gate: gate || null,
    entries: Number(entries) || 0,
    held: Number(held) || 0,
    deduped: Number(deduped) || 0,
    decisions: decisions && typeof decisions === 'object' ? decisions : {},
    logged: Number(logged) || 0,
    dedupedObservations: Number(dedupedObservations) || 0,
    writeErrors: Number(writeErrors) || 0,
    logPath: logPath || null,
    // P0-2：非任务候选面的观察汇总（null = 本轮未采到/判断上下文不可用）。
    info: info && typeof info === 'object' ? info : null,
    judgeContextError: judgeContextError || null,
  };
}
