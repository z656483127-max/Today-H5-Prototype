// 后台模型作业预算闸（#14④ task.run 2026-12-08；A5 扩到检查员/主动开口影子/关系抽取 2026-12-08）【L3】
//
// 跨 bundle 共享：闸门本体在 kernel/scheduler.js 的 globalThis[Symbol.for('tomorrow.budgetGate')]，
// Next 的 instrumentation 与 route 是两套模块实例，只有挂 globalThis 才能看到同一个闸（A5 保持不改）。
// 口径（A5）：内核 runJob 里所有 model:true 的作业都过这道闸；本模块覆盖其中 4 种：
//   ① task.run        后台任务执行者（#14）——顶层 runs/tokens 老账；token 按 agent-tasks 的 usage.tokens 对账（同一 taskId 只记一次）；
//   ② verify.check    检查员抽查（A5）——准入计次；模型调用在作业内、本层看不到真实 usage，按提示词上界保守预扣估算 token（只会多计不超支）；
//   ③ proactive.shadow 主动开口影子判断（A5）——**真判计次**（2026-12-09 审计 AG-01 修：tick 每 5 分钟一次准入，
//                    no_signal/unchanged/busy 这些不调模型的快速跳过不扣次；内核准入改走 precheckJobRun（只记 admissions 不扣 runs），
//                    影子作业确认真要调模型前调 consumeJobRun 才计 1 次真判）；token 从影子日志每条的 tokens 对账（影子日志是作业自己写的真实 usage）；
//   ④ 关系抽取       与记忆维护同一次模型调用（memory.maintain 作业）——看不到「这次有没有抽关系」，
//                    TOMORROW_RELATION_EXTRACT=1 时把 memory.maintain 准入全部计入关系预算（保守上界，只会多计）；
//                    超额 → 调用方既有降级：少一次记忆维护。
//   其它 model:true 作业（content.* / memory.extract / memory.profile 等）不拦（全量按角色预算属 A3 #12）。
// 闸门口径：超额 → 内核 runJob 返回 {ok:false, code:'budget_exhausted', skipped:'budget'}，各调用方按原降级路径走。
// 上限（env 可覆盖，非法/缺省回落默认；全部子账按业务日归零）：
//   task.run         TOMORROW_AGENT_TASK_DAILY_RUNS=10 / TOMORROW_AGENT_TASK_DAILY_TOKENS=400000
//   verify.check     TOMORROW_VERIFIER_DAILY_RUNS=20 / TOMORROW_VERIFIER_DAILY_TOKENS=460000
//   proactive.shadow TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS=48 / TOMORROW_PROACTIVE_SHADOW_DAILY_TOKENS=150000
//   关系抽取         TOMORROW_RELATION_DAILY_RUNS=200 / TOMORROW_RELATION_DAILY_TOKENS=100000
// 失败策略：预算账读/写失败不拦作业（fail-open，打 warn）；文件锁：多进程共用一个账本不丢计数。
// 可观测（2026-12-09 审计 AG-02 修）：超额拒绝不再静默——每次拒绝都 console.warn，并把 `blocked`（当日被拦次数）、
//   `exceededAt`（当日首次超限时间）连同对账结果一起落盘（persist）；子账里 `admissions`（准入尝试，含被拦）与
//   `runs`（真判计费）分开记，导出/读侧可分清「48 次准入」与「N 次真判」。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { setBudgetGate } from '../kernel/scheduler.js';
import { agentTasksPath, createAgentTaskStore } from '../agentTasks/store.js';
import { shadowLogPath } from '../readModels/proactiveShadow.js';

export const AGENT_TASK_BUDGET_VERSION = 1;
export const DEFAULT_DAILY_RUNS = 10;
export const DEFAULT_DAILY_TOKENS = 400000;
// A5：检查员 / 主动开口影子 / 关系抽取 的每日准入与 token 上限（env 可覆盖）
export const DEFAULT_VERIFY_DAILY_RUNS = 20;
export const DEFAULT_VERIFY_DAILY_TOKENS = 460000;
export const DEFAULT_SHADOW_DAILY_RUNS = 48;
export const DEFAULT_SHADOW_DAILY_TOKENS = 150000;
export const DEFAULT_RELATION_DAILY_RUNS = 200;
export const DEFAULT_RELATION_DAILY_TOKENS = 100000;
// 本层看不到真实 usage 的作业，准入时按提示词上界保守预扣（只会多计，不会超支）：
// 检查员输入 = 报告≤6000 + 材料≤16000 字符（按 1 token/字符保守上界）+ 输出/系统余量 ≈ 23000；
// 关系抽取是维护同一次调用的附加任务 = 任务文案 + 最多 5 条关系输出 ≈ 500。
export const VERIFY_EST_TOKENS = 23000;
export const RELATION_EST_TOKENS = 500;

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;

// A5：纳入预算闸的作业。bucket = 账本里作业子账的名字；task.run 走顶层老字段（保持 #14 账本兼容）。
// charge = 计次口径（2026-12-09 AG-01）：
//   'admission'（默认）= 内核准入即计一次（准入 == 真跑：检查员的作业体必然调模型；关系抽取就是记忆维护那一次调用）；
//   'actual'          = 只有作业内部确认真要调模型才计次（影子先算 no_signal/unchanged/busy，快速跳过不计）。
// 上限的 env 读取集中在 jobBudgetCaps 里用字面量（env-registry 门禁要能静态解析）。
export const JOB_BUDGET_KINDS = Object.freeze({
  'task.run': { label: '后台任务执行', legacy: true },
  'verify.check': { label: '检查员抽查', bucket: 'verify.check', estimateTokens: VERIFY_EST_TOKENS, charge: 'admission' },
  'proactive.shadow': { label: '主动开口影子判断', bucket: 'proactive.shadow', tokenSource: 'shadow-log', charge: 'actual' },
  'memory.maintain': { label: '关系抽取（记忆维护同一次调用）', bucket: 'memory.relations', estimateTokens: RELATION_EST_TOKENS, charge: 'admission' },
});

export function agentTaskBudgetPath(env = process.env) {
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'agent-task-budget.json');
}

function positiveCap(raw, fallback) {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

// 上限（env 可覆盖；非法/缺省回落默认值）
export function agentTaskBudgetCaps(env = process.env) {
  return {
    maxRuns: positiveCap(env.TOMORROW_AGENT_TASK_DAILY_RUNS, DEFAULT_DAILY_RUNS),
    maxTokens: positiveCap(env.TOMORROW_AGENT_TASK_DAILY_TOKENS, DEFAULT_DAILY_TOKENS),
  };
}

// A5：某个作业的当日子账上限；不受本闸覆盖（未登记/开关没开）→ null（放行，不改变原行为）。
// env 名用字面量直读（env-registry 门禁静态核对；动态键写法会被登记门判红）。
export function jobBudgetCaps(kind, env = process.env) {
  if (kind === 'verify.check') {
    return {
      maxRuns: positiveCap(env.TOMORROW_VERIFIER_DAILY_RUNS, DEFAULT_VERIFY_DAILY_RUNS),
      maxTokens: positiveCap(env.TOMORROW_VERIFIER_DAILY_TOKENS, DEFAULT_VERIFY_DAILY_TOKENS),
    };
  }
  if (kind === 'proactive.shadow') {
    return {
      maxRuns: positiveCap(env.TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS, DEFAULT_SHADOW_DAILY_RUNS),
      maxTokens: positiveCap(env.TOMORROW_PROACTIVE_SHADOW_DAILY_TOKENS, DEFAULT_SHADOW_DAILY_TOKENS),
    };
  }
  // 关系抽取随记忆维护同一次调用：只在 TOMORROW_RELATION_EXTRACT=1 时计入（默认关 → 记忆维护行为不变）
  if (kind === 'memory.maintain' && env.TOMORROW_RELATION_EXTRACT === '1') {
    return {
      maxRuns: positiveCap(env.TOMORROW_RELATION_DAILY_RUNS, DEFAULT_RELATION_DAILY_RUNS),
      maxTokens: positiveCap(env.TOMORROW_RELATION_DAILY_TOKENS, DEFAULT_RELATION_DAILY_TOKENS),
    };
  }
  return null;
}

const emptyState = () => ({ version: AGENT_TASK_BUDGET_VERSION, actors: {} });
const countOf = (value) => Math.max(0, Number(value) || 0);

function readState(filePath) {
  if (!fs.existsSync(filePath)) return { ok: true, state: emptyState() };
  try {
    const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!state || state.version !== AGENT_TASK_BUDGET_VERSION || !state.actors
      || typeof state.actors !== 'object' || Array.isArray(state.actors)) {
      return fail('agent_task_budget.storage_error', '后台任务预算账已损坏');
    }
    return { ok: true, state };
  } catch {
    return fail('agent_task_budget.storage_error', '后台任务预算账不可读');
  }
}

// 导出「我的数据」用只读快照（cc 复核 ③，2026-12-08）：只读账本文件，不建账、不对账、不写盘。
// 与 agentTaskBudgetStatus 的区别：status 会把已完成任务的 usage 对账写回（写盘），导出合同要求只读，
// 所以这里原样投影该账号的账本条目（day/runs/tokens + 作业子账），不触发任何写入。
// AG-02（2026-12-09）：作业子账投影补 admissions/blocked/exceededAt/上限/exceeded，读侧能分清「准入」与「真判」；
// 仍然只读（上限/超额都由 env + 账本值现场推导，不写盘）。
// 没有账本文件/没有该账号条目 → found:false（零值投影）；文件损坏 → 与其它读口一致的 storage_error。
export function readAgentTaskBudget({ actor, env = process.env } = {}) {
  if (!validActor(actor)) return fail('agent_task_budget.invalid_input', '需要有效账号');
  const filePath = agentTaskBudgetPath(env);
  const empty = { ok: true, found: false, day: null, runs: 0, tokens: 0, jobs: {} };
  if (!fs.existsSync(filePath)) return empty;
  const cur = readState(filePath);
  if (!cur.ok) return cur;
  const row = cur.state.actors[actor];
  if (!row || typeof row !== 'object' || Array.isArray(row)) return empty;
  const jobs = {};
  if (row.jobs && typeof row.jobs === 'object' && !Array.isArray(row.jobs)) {
    for (const [kind, spec] of Object.entries(JOB_BUDGET_KINDS)) {
      if (spec.legacy) continue;
      const bucket = row.jobs[spec.bucket];
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
      const caps = jobBudgetCaps(kind, env);
      const runs = countOf(bucket.runs);
      const tokens = countOf(bucket.tokens);
      jobs[spec.bucket] = {
        label: spec.label,
        charge: spec.charge || 'admission',
        runs, tokens,
        admissions: countOf(bucket.admissions),
        blocked: countOf(bucket.blocked),
        exceededAt: typeof bucket.exceededAt === 'string' && bucket.exceededAt ? bucket.exceededAt : null,
        ...(caps
          ? {
            maxRuns: caps.maxRuns,
            maxTokens: caps.maxTokens,
            remainingRuns: Math.max(0, caps.maxRuns - runs),
            remainingTokens: Math.max(0, caps.maxTokens - tokens),
            exceeded: runs >= caps.maxRuns || tokens >= caps.maxTokens,
          }
          : { enabled: false }),
      };
    }
  }
  return {
    ok: true, found: true,
    day: typeof row.day === 'string' ? row.day : null,
    runs: countOf(row.runs), tokens: countOf(row.tokens), jobs,
  };
}

// 业务日切换：账本按业务日（默认 Asia/Shanghai）归零，跨日的旧计数不带到今天；
// A5 起顶层（task.run）与作业子账（jobs）一起归零。
function activeBucket(state, actor, day) {
  const cur = state.actors[actor];
  if (cur && cur.day === day && Number.isFinite(cur.runs) && Number.isFinite(cur.tokens)) {
    if (!cur.accounted || typeof cur.accounted !== 'object' || Array.isArray(cur.accounted)) cur.accounted = {};
    return cur;
  }
  const fresh = { day, runs: 0, tokens: 0, accounted: {} };
  state.actors[actor] = fresh;
  return fresh;
}

// 作业子账里与可观测性有关的计数（2026-12-09 AG-02）：admissions 准入尝试、blocked 超额被拦次数、exceededAt 首次超限时间。
function ensureBucketCounters(bucket) {
  if (!Number.isFinite(bucket.admissions)) bucket.admissions = 0;
  if (!Number.isFinite(bucket.blocked)) bucket.blocked = 0;
  if (typeof bucket.exceededAt !== 'string' || !bucket.exceededAt) bucket.exceededAt = null;
  return bucket;
}

// 取（必要时建）某个作业的当日子账
function jobBucketOf(base, name) {
  if (!base.jobs || typeof base.jobs !== 'object' || Array.isArray(base.jobs)) base.jobs = {};
  const cur = base.jobs[name];
  if (!cur || !Number.isFinite(cur.runs) || !Number.isFinite(cur.tokens)) base.jobs[name] = { runs: 0, tokens: 0, accounted: {} };
  const bucket = base.jobs[name];
  if (!bucket.accounted || typeof bucket.accounted !== 'object' || Array.isArray(bucket.accounted)) bucket.accounted = {};
  return ensureBucketCounters(bucket);
}

// 把当日已完成任务的 usage.tokens 对账进预算账（同一 taskId 只记一次；任务记录里的 usage 被修正时补差额）。
// 只保留当前保留窗口里（每人最多 50 条）的任务 id，账本不随历史膨胀。
function reconcileLocked(state, { actor, day, zone, store, env = process.env }) {
  const bucket = activeBucket(state, actor, day);
  const taskStore = store || createAgentTaskStore({ filePath: agentTasksPath(env) });
  const listed = taskStore.list({ actor, limit: 50 });
  if (!listed || !listed.ok) return fail('agent_task_budget.storage_error', (listed && listed.message) || '后台任务记录不可读');
  const seen = new Set();
  let changed = false;
  for (const task of listed.items || []) {
    if (!task || typeof task.taskId !== 'string') continue;
    const finishedMs = Date.parse(String(task.finishedAt || task.updatedAt || ''));
    if (!Number.isFinite(finishedMs) || businessDayKey(finishedMs, zone) !== day) continue;
    seen.add(task.taskId);
    const tokens = Math.max(0, Number(task.usage && task.usage.tokens) || 0);
    const prior = bucket.accounted[task.taskId];
    if (prior === undefined) {
      bucket.accounted[task.taskId] = tokens;
      bucket.tokens += tokens;
      changed = true;
    } else if (prior !== tokens) {
      bucket.tokens += tokens - prior;
      bucket.accounted[task.taskId] = tokens;
      changed = true;
    }
  }
  for (const id of Object.keys(bucket.accounted)) {
    if (!seen.has(id)) { delete bucket.accounted[id]; changed = true; }
  }
  return { ok: true, bucket, changed };
}

// A5：影子日志里有每次真实调用的 tokens（readModels/proactiveShadow 写入），按条目 at 对账进影子子账；
// 同一 at 只记一次，日志里被淘汰的条目从账本移除（与 task.run 的对账口径一致）。
function reconcileShadowLocked(base, { actor, day, zone, env = process.env }) {
  const bucket = jobBucketOf(base, JOB_BUDGET_KINDS['proactive.shadow'].bucket);
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(shadowLogPath(env), 'utf8')); } catch { return { ok: true, bucket, changed: false }; }
  const rows = parsed && Array.isArray(parsed.rows) ? parsed.rows : [];
  const seen = new Set();
  let changed = false;
  for (const row of rows) {
    if (!row || row.actor !== actor || typeof row.at !== 'string' || seen.has(row.at)) continue;
    const ms = Date.parse(row.at);
    if (!Number.isFinite(ms) || businessDayKey(ms, zone) !== day) continue;
    seen.add(row.at);
    const tokens = Math.max(0, Number(row.tokens) || 0);
    const prior = bucket.accounted[row.at];
    if (prior === undefined) {
      bucket.accounted[row.at] = tokens;
      bucket.tokens += tokens;
      changed = true;
    } else if (prior !== tokens) {
      bucket.tokens += tokens - prior;
      bucket.accounted[row.at] = tokens;
      changed = true;
    }
  }
  for (const key of Object.keys(bucket.accounted)) {
    if (!seen.has(key)) { delete bucket.accounted[key]; changed = true; }
  }
  return { ok: true, bucket, changed };
}

// 超额拒绝（2026-12-09 AG-02）：不再静默——记 blocked/exceededAt、打日志、要求把对账/计数变化落盘。
// persist:true 由 withBudget 处理（结果 ok:false 时也写盘）；内核/调用方拿到的公开结果由 stripInternal 去掉内部标记。
function exceedJob({ kind, spec, used, caps, day, actor, now, reason }) {
  used.blocked += 1;
  if (!used.exceededAt) used.exceededAt = new Date(now).toISOString();
  const message = '今天的「' + spec.label + '」' + reason;
  console.warn('[agentTaskBudget] 超额拒绝 ' + kind + ' actor=' + actor + ' day=' + day
    + ' runs=' + used.runs + '/' + caps.maxRuns + ' tokens=' + used.tokens + '/' + caps.maxTokens
    + ' blocked=' + used.blocked + '：' + message);
  return {
    ok: false, code: 'agent_task_budget.exceeded', kind, bucket: spec.bucket, message, day,
    runs: used.runs, tokens: used.tokens, maxRuns: caps.maxRuns, maxTokens: caps.maxTokens,
    admissions: used.admissions, blocked: used.blocked, exceededAt: used.exceededAt,
    persist: true,
  };
}

// 内部字段不外泄（persist 只给 withBudget 看）
function stripInternal(result) {
  const { persist, ...publicResult } = result;
  return publicResult;
}

// 预算账事务：读 → 业务日切换/对账 → 调用方判定 → 有变化才原子写回
function withBudget({ actor, env = process.env, now = Date.now(), store = null }, fn) {
  if (!validActor(actor)) return fail('agent_task_budget.invalid_input', '需要有效账号');
  const filePath = agentTaskBudgetPath(env);
  try {
    return withFileLock(filePath, () => {
      const cur = readState(filePath);
      if (!cur.ok) return cur;
      const zone = businessTimeZone(env);
      const day = businessDayKey(now, zone);
      const result = fn(cur.state, { day, zone });
      if (!result || result.none) return result;
      if (result.ok === false) {
        // AG-02：超额拒绝也要落盘——准入/被拦/对账痕迹是审计证据（只有回调明确 persist 时才写，避免无意义写）。
        if (result.persist) persistStateAtomic(filePath, cur.state);
        return result;
      }
      const saved = persistStateAtomic(filePath, cur.state);
      return saved.ok ? result : fail('agent_task_budget.storage_error', '后台任务预算写入失败');
    }, { waitMs: 1000 });
  } catch (e) {
    return fail('agent_task_budget.storage_error', '后台任务预算暂时不可用：' + String((e && e.message) || e).slice(0, 120));
  }
}

// 台账视图（测试/运维/页面可用）：task.run 的当日已用次数、已计入 token、剩余额度、是否超额；
// A5 起另带 jobs 子账（检查员/影子/关系抽取的准入与 token、剩余、是否超额）。
// AG-02 起子账另带 admissions/blocked/exceededAt，读侧能分清「准入」与「真判」。
export function agentTaskBudgetStatus({ actor, env = process.env, now = Date.now(), store = null } = {}) {
  return withBudget({ actor, env, now, store }, (state, { day, zone }) => {
    const accounted = reconcileLocked(state, { actor, day, zone, store, env });
    if (!accounted.ok) return accounted;
    const caps = agentTaskBudgetCaps(env);
    const used = accounted.bucket;
    const jobs = {};
    for (const [kind, spec] of Object.entries(JOB_BUDGET_KINDS)) {
      if (spec.legacy) continue;
      const jobCaps = jobBudgetCaps(kind, env);
      if (!jobCaps) { jobs[spec.bucket] = { kind, label: spec.label, enabled: false }; continue; }
      const rec = spec.tokenSource === 'shadow-log'
        ? reconcileShadowLocked(used, { actor, day, zone, env })
        : { ok: true, bucket: jobBucketOf(used, spec.bucket) };
      if (!rec.ok) return rec;
      const bucket = rec.bucket;
      jobs[spec.bucket] = {
        kind, label: spec.label, enabled: true,
        runs: bucket.runs, tokens: bucket.tokens,
        admissions: bucket.admissions, blocked: bucket.blocked, exceededAt: bucket.exceededAt,
        maxRuns: jobCaps.maxRuns, maxTokens: jobCaps.maxTokens,
        remainingRuns: Math.max(0, jobCaps.maxRuns - bucket.runs),
        remainingTokens: Math.max(0, jobCaps.maxTokens - bucket.tokens),
        exceeded: bucket.runs >= jobCaps.maxRuns || bucket.tokens >= jobCaps.maxTokens,
      };
    }
    return {
      ok: true, day,
      runs: used.runs, tokens: used.tokens,
      maxRuns: caps.maxRuns, maxTokens: caps.maxTokens,
      remainingRuns: Math.max(0, caps.maxRuns - used.runs),
      remainingTokens: Math.max(0, caps.maxTokens - used.tokens),
      exceeded: used.runs >= caps.maxRuns || used.tokens >= caps.maxTokens,
      jobs,
    };
  });
}

// 闸门口径：先对账（把这一轮之前已完成任务的模型用量计入预算），再判定；放行时占用 1 次准入。
export function consumeAgentTaskRun({ actor, env = process.env, now = Date.now(), store = null } = {}) {
  return withBudget({ actor, env, now, store }, (state, { day, zone }) => {
    const accounted = reconcileLocked(state, { actor, day, zone, store, env });
    if (!accounted.ok) return accounted;
    const caps = agentTaskBudgetCaps(env);
    const used = accounted.bucket;
    if (used.runs >= caps.maxRuns) {
      console.warn('[agentTaskBudget] 超额拒绝 task.run actor=' + actor + ' day=' + day + ' runs=' + used.runs + '/' + caps.maxRuns + '：今天的后台任务次数用完了（' + caps.maxRuns + ' 次）');
      return { ok: false, code: 'agent_task_budget.exceeded', message: '今天的后台任务次数用完了（' + caps.maxRuns + ' 次）', day, runs: used.runs, tokens: used.tokens, maxRuns: caps.maxRuns, maxTokens: caps.maxTokens, persist: true };
    }
    if (used.tokens >= caps.maxTokens) {
      console.warn('[agentTaskBudget] 超额拒绝 task.run actor=' + actor + ' day=' + day + ' tokens=' + used.tokens + '/' + caps.maxTokens + '：今天的后台任务额度用完了（' + caps.maxTokens + ' tokens）');
      return { ok: false, code: 'agent_task_budget.exceeded', message: '今天的后台任务额度用完了（' + caps.maxTokens + ' tokens）', day, runs: used.runs, tokens: used.tokens, maxRuns: caps.maxRuns, maxTokens: caps.maxTokens, persist: true };
    }
    used.runs += 1;
    return { ok: true, day, runs: used.runs, tokens: used.tokens, maxRuns: caps.maxRuns, maxTokens: caps.maxTokens, remainingRuns: Math.max(0, caps.maxRuns - used.runs), remainingTokens: Math.max(0, caps.maxTokens - used.tokens) };
  });
}

// A5：其余 3 种作业的「真跑」计次口径（准入计次的作业准入即计；真判计次的影子只在确认真调模型时调这里）。
// token：影子按日志对账、检查员/关系抽取按保守估算预扣。
export function consumeJobRun({ kind, actor, env = process.env, now = Date.now() } = {}) {
  const spec = JOB_BUDGET_KINDS[kind];
  const caps = jobBudgetCaps(kind, env);
  if (!spec || !caps) return { ok: true, skipped: 'not_covered' };
  return withBudget({ actor, env, now }, (state, { day, zone }) => {
    const base = activeBucket(state, actor, day);
    const rec = spec.tokenSource === 'shadow-log'
      ? reconcileShadowLocked(base, { actor, day, zone, env })
      : { ok: true, bucket: jobBucketOf(base, spec.bucket) };
    if (!rec.ok) return rec;
    const used = rec.bucket;
    // 准入计次的作业（检查员/关系抽取）：这里同时就是准入，记 1 次准入尝试；
    // 真判计次的影子：准入由 precheckJobRun 记，这里只记真判（避免同一 tick 重复计准入）。
    if (spec.charge !== 'actual') used.admissions += 1;
    if (used.runs >= caps.maxRuns) return exceedJob({ kind, spec, used, caps, day, actor, now, reason: '次数用完了（' + caps.maxRuns + ' 次）' });
    if (used.tokens >= caps.maxTokens) return exceedJob({ kind, spec, used, caps, day, actor, now, reason: '额度用完了（' + caps.maxTokens + ' tokens）' });
    used.runs += 1;
    if (spec.estimateTokens) used.tokens += spec.estimateTokens;
    return {
      ok: true, kind, bucket: spec.bucket, day,
      runs: used.runs, tokens: used.tokens, admissions: used.admissions, blocked: used.blocked,
      maxRuns: caps.maxRuns, maxTokens: caps.maxTokens,
      remainingRuns: Math.max(0, caps.maxRuns - used.runs), remainingTokens: Math.max(0, caps.maxTokens - used.tokens),
    };
  });
}

// A5 的准入预检（2026-12-09 AG-01 修）：真判计次的作业（proactive.shadow）在准入时只查上限 + 记 1 次准入尝试，
// 不扣 runs；作业内部确认真要调模型时再调 consumeJobRun 计 1 次真判。tick 的 no_signal/unchanged/busy 因此不耗次数。
// 超额时同样记 blocked/exceededAt 并落盘（AG-02：打满不再静默），返回内核可识别的 skipped:'budget' 原因。
export function precheckJobRun({ kind, actor, env = process.env, now = Date.now() } = {}) {
  const spec = JOB_BUDGET_KINDS[kind];
  const caps = jobBudgetCaps(kind, env);
  if (!spec || !caps) return { ok: true, skipped: 'not_covered' };
  return withBudget({ actor, env, now }, (state, { day, zone }) => {
    const base = activeBucket(state, actor, day);
    const rec = spec.tokenSource === 'shadow-log'
      ? reconcileShadowLocked(base, { actor, day, zone, env })
      : { ok: true, bucket: jobBucketOf(base, spec.bucket) };
    if (!rec.ok) return rec;
    const used = rec.bucket;
    used.admissions += 1;
    if (used.runs >= caps.maxRuns) return exceedJob({ kind, spec, used, caps, day, actor, now, reason: '次数用完了（' + caps.maxRuns + ' 次）' });
    if (used.tokens >= caps.maxTokens) return exceedJob({ kind, spec, used, caps, day, actor, now, reason: '额度用完了（' + caps.maxTokens + ' tokens）' });
    return {
      ok: true, admitted: true, kind, bucket: spec.bucket, day,
      runs: used.runs, tokens: used.tokens, admissions: used.admissions, blocked: used.blocked,
      maxRuns: caps.maxRuns, maxTokens: caps.maxTokens,
      remainingRuns: Math.max(0, caps.maxRuns - used.runs), remainingTokens: Math.max(0, caps.maxTokens - used.tokens),
    };
  });
}

// 装进内核预算闸（跨 bundle 共享由 scheduler 的 globalThis 保证）：
//   task.run        → #14 老口径（agent-tasks usage 对账 + 次数/token 上限）；
//   verify.check / memory.maintain(关系抽取开关开) → A5 准入即计次；
//   proactive.shadow → A5 真判计次：准入只预检（precheckJobRun），作业内真要调模型才 consumeJobRun；
//   其它作业一律放行。放行返回 true；超额返回带原因的对象（内核把原因塞进 runJob 结果，调用方仍按 skipped:'budget' 降级）。
// 幂等：重复调用只是把同一口径的闸重新装上（Next instrumentation 热重载/多入口都安全）。
export function installAgentTaskBudgetGate({ env = process.env, store = null } = {}) {
  const taskStore = store || createAgentTaskStore({ filePath: agentTasksPath(env) });
  setBudgetGate(({ kind, actor } = {}) => {
    try {
      if (kind === 'task.run') {
        const r = consumeAgentTaskRun({ actor, env, store: taskStore });
        if (r.ok) return true;
        // 只有「确实超额」才拦；预算账读/写失败 fail-open（预算设施故障不把后台任务全停）。
        return r.code !== 'agent_task_budget.exceeded' ? true : stripInternal(r);
      }
      const spec = JOB_BUDGET_KINDS[kind];
      if (!spec || !jobBudgetCaps(kind, env)) return true;
      const r = spec.charge === 'actual'
        ? precheckJobRun({ kind, actor, env })
        : consumeJobRun({ kind, actor, env });
      if (r.ok) return true;
      return r.code !== 'agent_task_budget.exceeded' ? true : stripInternal(r);
    } catch {
      return true;
    }
  });
  return true;
}
