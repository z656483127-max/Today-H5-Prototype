// 后台任务预算闸（任务 #14④，2026-12-08）【L3】
//
// 核对结论（改前）：内核调度器里的预算闸 setBudgetGate() 没有任何调用方——scheduler.gateBudget 的
// budgetGate 恒为 null，所以「task.run 受预算闸约束」此前只在注释里成立（不过闸那条分支是死代码）；
// 同时 task_agent 的执行者只把模型 usage 写回 agent-tasks 记录，不进入任何用量/预算账，
// 后台任务实际上既没有预算上限、模型调用也不计入预算。
//
// 本模块补上「后台任务」这一段预算（A3 #12 的全量按角色记账是另一件事，这里只覆盖 task.run）：
//   · 预算账：JSON 域 agent-task-budget.json（STORE_DATA_DIR/agent-task-budget.json，按账号 + 业务日）。
//     每天每人两道上限：准入次数 TOMORROW_AGENT_TASK_DAILY_RUNS（默认 10 次），
//     模型 token TOMORROW_AGENT_TASK_DAILY_TOKENS（默认 400000）。
//   · 计量：执行循环（agentTasks/executor）把真实 usage（calls/tokens）经 patch 写进任务记录；本模块在
//     每次闸门/查询时把「当日已完成任务」的 usage.tokens 对账进预算账（同一 taskId 只记一次）——
//     即后台任务的模型调用计入预算。只读 agent-tasks 记录，不改 cc 的后台任务核心逻辑。
//   · 闸门：installAgentTaskBudgetGate() 把本闸装进内核（setBudgetGate），只拦 task.run；超额 →
//     runJob 返回 {ok:false, skipped:'budget'}，application/agentTasks.js 既有分支把任务标失败并回报
//     「今天的额度用完了，任务没跑」。其它作业不拦（全量预算属 A3 #12，避免改变记忆/洞察的既有降级行为）。
//   · 失败策略：预算账读/写失败不拦任务（fail-open，打 warn）——预算设施故障不能把后台任务全停；
//     只有「确实超额」才拒绝。
//   · 文件锁：读写同一把 fileLock，多进程（Next server / server-3803 / demo）共用一个账本不丢计数。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { setBudgetGate } from '../kernel/scheduler.js';
import { agentTasksPath, createAgentTaskStore } from '../agentTasks/store.js';

export const AGENT_TASK_BUDGET_VERSION = 1;
export const DEFAULT_DAILY_RUNS = 10;
export const DEFAULT_DAILY_TOKENS = 400000;

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;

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

const emptyState = () => ({ version: AGENT_TASK_BUDGET_VERSION, actors: {} });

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

// 业务日切换：账本按业务日（默认 Asia/Shanghai）归零，跨日的旧计数不带到今天
function bucketOf(state, actor, day) {
  const cur = state.actors[actor];
  if (!cur || cur.day !== day || !Number.isFinite(cur.runs) || !Number.isFinite(cur.tokens)) {
    return { day, runs: 0, tokens: 0, accounted: {} };
  }
  if (!cur.accounted || typeof cur.accounted !== 'object' || Array.isArray(cur.accounted)) cur.accounted = {};
  return cur;
}

// 把当日已完成任务的 usage.tokens 对账进预算账（同一 taskId 只记一次；任务记录里的 usage 被修正时补差额）。
// 只保留当前保留窗口里（每人最多 50 条）的任务 id，账本不随历史膨胀。
function reconcileLocked(state, { actor, day, zone, store, env = process.env }) {
  const bucket = bucketOf(state, actor, day);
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
  state.actors[actor] = bucket;
  return { ok: true, bucket, changed };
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
      if (!result || result.ok === false || result.none) return result;
      const saved = persistStateAtomic(filePath, cur.state);
      return saved.ok ? result : fail('agent_task_budget.storage_error', '后台任务预算写入失败');
    }, { waitMs: 1000 });
  } catch (e) {
    return fail('agent_task_budget.storage_error', '后台任务预算暂时不可用：' + String((e && e.message) || e).slice(0, 120));
  }
}

// 台账视图（测试/运维/页面可用）：当日已用次数、已计入 token、剩余额度、是否超额
export function agentTaskBudgetStatus({ actor, env = process.env, now = Date.now(), store = null } = {}) {
  return withBudget({ actor, env, now, store }, (state, { day, zone }) => {
    const accounted = reconcileLocked(state, { actor, day, zone, store, env });
    if (!accounted.ok) return accounted;
    const caps = agentTaskBudgetCaps(env);
    const used = accounted.bucket;
    return {
      ok: true, day,
      runs: used.runs, tokens: used.tokens,
      maxRuns: caps.maxRuns, maxTokens: caps.maxTokens,
      remainingRuns: Math.max(0, caps.maxRuns - used.runs),
      remainingTokens: Math.max(0, caps.maxTokens - used.tokens),
      exceeded: used.runs >= caps.maxRuns || used.tokens >= caps.maxTokens,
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
      return { ok: false, code: 'agent_task_budget.exceeded', message: '今天的后台任务次数用完了（' + caps.maxRuns + ' 次）', day, runs: used.runs, tokens: used.tokens, maxRuns: caps.maxRuns, maxTokens: caps.maxTokens };
    }
    if (used.tokens >= caps.maxTokens) {
      return { ok: false, code: 'agent_task_budget.exceeded', message: '今天的后台任务额度用完了（' + caps.maxTokens + ' tokens）', day, runs: used.runs, tokens: used.tokens, maxRuns: caps.maxRuns, maxTokens: caps.maxTokens };
    }
    used.runs += 1;
    return { ok: true, day, runs: used.runs, tokens: used.tokens, maxRuns: caps.maxRuns, maxTokens: caps.maxTokens, remainingRuns: Math.max(0, caps.maxRuns - used.runs), remainingTokens: Math.max(0, caps.maxTokens - used.tokens) };
  });
}

// 装进内核预算闸：只拦 task.run（model:true 作业里本期只覆盖后台任务）；其它作业一律放行。
// 幂等：重复调用只是把同一口径的闸重新装上（Next instrumentation 热重载/多入口都安全）。
export function installAgentTaskBudgetGate({ env = process.env, store = null } = {}) {
  const taskStore = store || createAgentTaskStore({ filePath: agentTasksPath(env) });
  setBudgetGate(({ kind, actor } = {}) => {
    if (kind !== 'task.run') return true;
    try {
      const r = consumeAgentTaskRun({ actor, env, store: taskStore });
      if (r.ok) return true;
      // 只有「确实超额」才拦；预算账读/写失败 fail-open（预算设施故障不把后台任务全停）。
      return r.code !== 'agent_task_budget.exceeded';
    } catch {
      return true;
    }
  });
  return true;
}
