// 调度内核（cc 2026-12-08，AGENT-ROLES §6.3）【shared-contract，零依赖】——「不乱」的那一层：确定性代码，不是 LLM。
// 所有登记在 kernel/jobs.js 的工作都经这里进入：
//   · 开关：flag 值为 '0' → 不跑（返回 skipped:'disabled'，调用方按原降级路径走）；
//   · 单飞：同一人同一种作业同一 key 正在跑/排队 → 合并到同一个结果（不重复调模型）；不给 key = 不合并（每次都跑）；
//     busy:'skip' 的作业（定时巡检）上一轮没跑完时这一轮直接跳过（skipped:'busy'），不排在后面等；
//   · 车道：同一人同一车道串行（concurrency），全局并发上限（globalConcurrency），车道内按优先级先高后低；
//   · 预算：setBudgetGate(fn) 由用量计量（A3/A5）接入，只管会调模型的作业；不过闸 → {ok:false, code:'budget_exhausted'}（调用方走原降级路径）；闸可返回 false 或带 code/message 的 {ok:false}（后者原因随结果返回，便于审计/测试）；
//   · 超时：每个作业一个 AbortSignal（开始执行时起算，排队时间不算），作业函数拿到 signal；
//     作业不理 signal 也不会占死车道：超时即返回 timeout 并放行同车道下一个（那个作业自己在后台收尾）；
//   · 审计：每个作业谁触发、哪种、哪个角色、排队多久、跑多久、结果码——内存环形缓冲，按人可查。
// 作业失败只影响这一个作业（结果 ok:false），不抛到调用方，不连带同车道后续作业。
import { JOBS, LANES, jobSpec, jobFlag } from './jobs.js';

const AUDIT_MAX = 1000;
const audit = [];
let seq = 0;
// 跨 bundle 共享：Next 的 instrumentation 与 route 是两套 webpack 模块实例，
// 模块级变量不共享——挂 globalThis 才能让安装方（instrumentation）与消费方（route）看到同一个闸。
const BUDGET_GATE_KEY = Symbol.for('tomorrow.budgetGate');
function getBudgetGate() { return globalThis[BUDGET_GATE_KEY] || null; }
const inflight = new Map();      // actor|kind|key → promise（单飞）
const lanes = new Map();         // actor|lane → { running, queue: [{prio, seq, start}] }
const globalRunning = new Map(); // lane → n
const globalWaiters = new Map(); // lane → [start]

export function setBudgetGate(fn) { globalThis[BUDGET_GATE_KEY] = typeof fn === 'function' ? fn : null; }

function record(entry) {
  audit.push(entry);
  if (audit.length > AUDIT_MAX) audit.splice(0, audit.length - AUDIT_MAX);
}
// 审计结果码：作业内部因预算拒绝（AG-01 起影子会在作业体内 consumeJobRun）与准入被拦统一记 skipped:budget，
// 读 kernelAudit 时不必区分「哪一层拦的」；其它 ok:false 仍按原 code（timeout/job_error/...）。
const codeOf = (r) => {
  if (r && r.ok === false) return r.skipped ? 'skipped:' + r.skipped : String(r.code || 'failed');
  return r && r.skipped ? 'skipped:' + r.skipped : 'ok';
};

function enabled(kind, env) { const flag = jobFlag(kind); return !flag || env[flag] !== '0'; }

function gateBudget(kind, spec, actor) {
  const budgetGate = getBudgetGate();
  if (!budgetGate || !spec.model) return true;
  try { return budgetGate({ kind, role: spec.role, task: spec.task, actor }); } catch { return true; }
}

// 全局并发闸（每车道）
function acquireGlobal(lane) {
  const cap = LANES[lane].globalConcurrency;
  const n = globalRunning.get(lane) || 0;
  if (n < cap) { globalRunning.set(lane, n + 1); return Promise.resolve(); }
  return new Promise((resolve) => { const w = globalWaiters.get(lane) || []; w.push(() => { globalRunning.set(lane, (globalRunning.get(lane) || 0) + 1); resolve(); }); globalWaiters.set(lane, w); });
}
function releaseGlobal(lane) {
  globalRunning.set(lane, Math.max(0, (globalRunning.get(lane) || 1) - 1));
  const w = globalWaiters.get(lane);
  if (w && w.length) w.shift()();
}

// 同人同车道：并发上限 + 优先级队列
function acquireLane(actor, lane, prio) {
  const key = actor + '|' + lane;
  const st = lanes.get(key) || { running: 0, queue: [] };
  lanes.set(key, st);
  if (st.running < LANES[lane].concurrency && !st.queue.length) { st.running++; return Promise.resolve(); }
  return new Promise((resolve) => {
    st.queue.push({ prio, seq: ++seq, start: () => { st.running++; resolve(); } });
    st.queue.sort((a, b) => b.prio - a.prio || a.seq - b.seq);
  });
}
function releaseLane(actor, lane) {
  const key = actor + '|' + lane;
  const st = lanes.get(key);
  if (!st) return;
  st.running = Math.max(0, st.running - 1);
  if (st.queue.length && st.running < LANES[lane].concurrency) st.queue.shift().start();
  else if (!st.running && !st.queue.length) lanes.delete(key);
}

/**
 * 异步作业入口。fn(signal) 返回结果（约定 {ok,...}）；返回值同 fn，或 {ok:true, skipped:'disabled'|'budget'}。
 * ctx: { actor='*', key=null（null=不单飞）, busy='join'|'skip', trigger='', timeoutMs=60000, env=process.env }
 */
export function runJob(kind, ctx, fn) {
  const spec = jobSpec(kind);
  const { actor = '*', key = null, busy = 'join', trigger = '', timeoutMs = 60000, env = process.env } = ctx || {};
  const base = { kind, actor, role: spec.role, task: spec.task, lane: spec.lane, trigger, at: Date.now() };
  if (!enabled(kind, env)) { record({ ...base, code: 'skipped:disabled', waitMs: 0, ms: 0 }); return Promise.resolve({ ok: true, skipped: 'disabled' }); }
  const budget = gateBudget(kind, spec, actor);
  if (budget === false || (budget && typeof budget === 'object' && budget.ok === false)) {
    record({ ...base, code: 'skipped:budget', waitMs: 0, ms: 0 });
    return Promise.resolve({ ok: false, code: 'budget_exhausted', skipped: 'budget', ...(budget && typeof budget === 'object' ? { budget } : {}) });
  }
  const flightKey = key == null ? null : actor + '|' + kind + '|' + key;
  if (flightKey && inflight.has(flightKey)) {
    if (busy === 'skip') { record({ ...base, code: 'skipped:busy', waitMs: 0, ms: 0 }); return Promise.resolve({ ok: true, skipped: 'busy' }); }
    record({ ...base, code: 'coalesced', waitMs: 0, ms: 0 });
    return inflight.get(flightKey);
  }
  const lane = spec.lane;
  const job = (async () => {
    const queued = Date.now();
    if (lane !== 'inline') { await acquireLane(actor, lane, spec.priority); await acquireGlobal(lane); }
    const started = Date.now();
    let result;
    // 计时器随作业结束即清；unref：不因后台作业挂住进程（与原 AbortSignal.timeout 一致）
    const ctrl = new AbortController();
    const { signal } = ctrl;
    let timer;
    const aborted = new Promise((resolve) => {
      timer = setTimeout(() => { ctrl.abort(Object.assign(new Error('kernel job timeout: ' + kind), { name: 'TimeoutError' })); resolve({ ok: false, code: 'timeout' }); }, timeoutMs);
      timer.unref?.();
    });
    try { result = await Promise.race([Promise.resolve().then(() => fn(signal)), aborted]); }
    catch (e) { result = { ok: false, code: e && e.name === 'TimeoutError' ? 'timeout' : 'job_error', message: String((e && e.message) || e).slice(0, 200) }; }
    finally {
      clearTimeout(timer);
      if (lane !== 'inline') { releaseGlobal(lane); releaseLane(actor, lane); }
      if (flightKey && inflight.get(flightKey) === job) inflight.delete(flightKey);
    }
    record({ ...base, code: codeOf(result), waitMs: started - queued, ms: Date.now() - started });
    return result;
  })();
  if (flightKey) inflight.set(flightKey, job);
  return job;
}

/** 同步作业入口（调用方要同步结果的老入口，如例程/简报 tick）：只做开关、审计，不排队。 */
export function runJobSync(kind, ctx, fn) {
  const spec = jobSpec(kind);
  const { actor = '*', trigger = '', env = process.env } = ctx || {};
  const base = { kind, actor, role: spec.role, task: spec.task, lane: spec.lane, trigger, at: Date.now() };
  if (!enabled(kind, env)) { record({ ...base, code: 'skipped:disabled', waitMs: 0, ms: 0 }); return null; }
  const started = Date.now();
  try {
    const result = fn();
    record({ ...base, code: codeOf(result), waitMs: 0, ms: Date.now() - started });
    return result;
  } catch (e) {
    record({ ...base, code: 'job_error', waitMs: 0, ms: Date.now() - started });
    throw e;
  }
}

/** 审计：按人（只看自己的 + 全局 tick 不含个人数据）；最近的在前 */
export function kernelAudit({ actor = null, limit = 100 } = {}) {
  const rows = actor == null ? audit : audit.filter((r) => r.actor === actor);
  return rows.slice(-limit).reverse();
}

/** 现状：每条车道排队/运行数（运维与测试用） */
export function kernelState() {
  const out = {};
  for (const [k, st] of lanes) out[k] = { running: st.running, queued: st.queue.length };
  return { lanes: out, inflight: inflight.size, global: Object.fromEntries(globalRunning), registered: Object.keys(JOBS).length };
}

// 测试用：等某人某作业跑完
export function kernelJob(actor, kind, key = '') { return inflight.get(actor + '|' + kind + '|' + key) || null; }
