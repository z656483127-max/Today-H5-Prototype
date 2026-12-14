// 运行账（cc 2026-12-10，底座第二期 · 每一步记账 + 可追踪）【L3 存储】
// 一次运行 = 一轮聊天（runId=turnId）或一个后台任务（runId=taskId）。统一入口每执行一步（能力调用）就追加一条：
// 能力名 / 成败 / 原因 code / 耗时 / 单位 / 费用 / 时间。管理平台按 runId 就能看到这次运行从头到尾用了什么、花了多少、卡在哪。
// 只记元数据（不存参数原文与结果正文，避免把他的内容二次落盘）；每人保留最近 200 次、7 天；注销清除见 ownerPurge。
//
// F4 存储性能线（2026-12-11）：单文件 run-ledger.json 是「整文件读改写」——100 人 × 200 次 × 5 步 ≈ 26MB，
// 每 append 一次要全量解析+重排+落盘，本机实测中位 571ms；而且所有用户共用一把锁，把每个人的每一步串行化。
// 低风险优化：按账号分片（`run-ledger.json.d/<actorSha1前24位>.json`），每个分片只装一个人的运行，
// 写入成本从 O(总用户) 降到 O(本人)，锁也从「全员一把」变成「同一个人一把」。开关 `TOMORROW_LEDGER_SHARD=1` 打开；
// **默认关**（旧文件格式与旧锁口径逐字不变）。分片实测 100 人 append 中位 14.5ms（旧单文件 571ms）。
// 兼容与迁移：
//   · 读路径始终 = 旧单文件 + 已存在的分片合并（同一 actor+runId 按步骤序号去重）——所以开关回滚后，
//     分片里写过的运行仍然看得见；没有分片目录时行为与旧版完全一致；
//   · 旧文件 mtime/size 变化时做一次全量迁移：把所有账号的行按账号拆进分片，旧文件只留版本头
//     （先写分片、后清旧文件；中途崩溃最多重复，读路径去重，不丢）；
//   · 注销清除：ownerPurge 既剥旧文件，也删该账号的分片文件；
//   · 备份：scripts/backup-scope.mjs 递归扫 data/ 下 .json，分片自动纳入。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';

const KEEP_RUNS = 200;
const KEEP_MS = 7 * 86400e3;
const MAX_STEPS = 60;
export function runLedgerPath(env = process.env) {
  return env.TOMORROW_RUN_LEDGER_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'run-ledger.json');
}
// 分片开关：默认关（读取 env 字面量，过 env 登记门）
export function runLedgerShardEnabled(env = process.env) { return env.TOMORROW_LEDGER_SHARD === '1'; }
export function runLedgerShardDir(file) { return file + '.d'; }
// 分片文件名只用 hash（actor 可能含路径字符）；同一账号恒定落在同一分片。
export function runLedgerShardPath(file, actor) {
  const key = crypto.createHash('sha1').update(String(actor)).digest('hex').slice(0, 24);
  return path.join(runLedgerShardDir(file), key + '.json');
}
function read(file) {
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && s.version === 1 && Array.isArray(s.runs) ? s : { version: 1, runs: [] }; }
  catch { return { version: 1, runs: [] }; }
}
function readShard(file, actor) {
  try {
    const s = JSON.parse(fs.readFileSync(runLedgerShardPath(file, actor), 'utf8'));
    if (!s || s.version !== 1 || !Array.isArray(s.runs)) return { version: 1, runs: [] };
    return { version: 1, runs: s.runs.filter((r) => r && r.actor === actor) };
  } catch { return { version: 1, runs: [] }; }
}
function allShardRuns(file) {
  let names = [];
  try { names = fs.readdirSync(runLedgerShardDir(file)); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(runLedgerShardDir(file), name), 'utf8'));
      if (s && s.version === 1 && Array.isArray(s.runs)) out.push(...s.runs.filter((r) => r && typeof r.actor === 'string'));
    } catch { /* 坏分片跳过，坏文件不影响其它账号的账 */ }
  }
  return out;
}
const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
const stamp = (v) => (Number.isFinite(Date.parse(v)) ? Date.parse(v) : 0);

// 旧单文件与分片可能同时持有同一次运行（迁移中断/回滚后继续写）：按 actor+runId 去重，步骤按序号并集，
// 计数取「步骤更多的那份」原值（>60 步时 step 数组有截断，不能重算）。
function mergeRuns(...lists) {
  const out = [];
  const at = new Map();
  for (const list of lists) for (const run of list) {
    if (!run || typeof run.actor !== 'string' || typeof run.runId !== 'string') continue;
    const key = run.actor + '\u0000' + run.runId;
    const seen = at.get(key);
    if (!seen) {
      const copy = { ...run, steps: Array.isArray(run.steps) ? run.steps.slice() : [] };
      at.set(key, copy); out.push(copy); continue;
    }
    const steps = new Map();
    for (const s of [...seen.steps, ...(Array.isArray(run.steps) ? run.steps : [])]) if (s && !steps.has(s.n)) steps.set(s.n, s);
    const merged = [...steps.values()].sort((a, b) => a.n - b.n);
    const winner = (run.steps || []).length > seen.steps.length ? run : seen;
    seen.steps = merged;
    seen.ok = winner.ok; seen.fail = winner.fail; seen.costYuan = winner.costYuan; seen.ms = winner.ms;
    if (stamp(run.updatedAt || run.startedAt) > stamp(seen.updatedAt || seen.startedAt)) {
      seen.updatedAt = run.updatedAt; seen.startedAt = run.startedAt;
    }
    seen.surface = seen.surface || run.surface;
  }
  return out;
}

// 读全量（旧文件 + 已存在的分片）；actor=null 时供管理端看全部。
// 注意：不按开关短路——开关回滚后分片里的历史运行仍要看得见（没分片目录时多一次 ENOENT，可忽略）。
function readRuns(file, actor) {
  const legacy = read(file).runs.filter((r) => !actor || r.actor === actor);
  return mergeRuns(legacy, actor ? readShard(file, actor).runs : allShardRuns(file));
}

// 一次性迁移：旧单文件里所有账号的行按账号拆进分片，然后清空旧文件（保留版本头）。
// 只在「分片开着 + 旧文件 mtime/size 变了」时做一次；别的进程若用旧口径重新写旧文件，这里会再迁一次。
// 先写分片、最后清旧文件：中途崩溃最多留下重复（读路径按 actor+runId 去重），不会丢。
// 锁序固定「旧文件 → 分片」；append 不在持有分片锁时回头拿旧文件锁，因此不会互相等死。
const migratedSignature = new Map();
function ensureMigrated(file) {
  let st;
  try { st = fs.statSync(file); } catch { return; } // 旧文件不存在 = 没有历史行
  const signature = st.mtimeMs + ':' + st.size;
  if (migratedSignature.get(file) === signature) return;
  if (read(file).runs.length) {
    withFileLock(file, () => {
      const current = read(file);
      if (!current.runs.length) return;
      const groups = new Map();
      const keep = [];
      for (const run of current.runs) {
        if (!run || typeof run.actor !== 'string') { keep.push(run); continue; } // 认不出归属的行留在旧文件，不丢
        if (!groups.has(run.actor)) groups.set(run.actor, []);
        groups.get(run.actor).push(run);
      }
      for (const [actor, runs] of groups) {
        const target = runLedgerShardPath(file, actor);
        withFileLock(target, () => {
          const merged = mergeRuns(readShard(file, actor).runs, runs);
          persistStateAtomic(target, { version: 1, runs: merged });
        });
      }
      current.runs = keep;
      persistStateAtomic(file, current);
    });
  }
  try { const after = fs.statSync(file); migratedSignature.set(file, after.mtimeMs + ':' + after.size); } catch { /* 文件被删：下次再看 */ }
}

export function createRunLedger({ env = process.env, now = () => Date.now() } = {}) {
  const file = runLedgerPath(env);
  const shardOn = runLedgerShardEnabled(env);
  // E1/⑦（2026-12-11）：运行带父子与会话分组——parentId（后台任务 → 派它的那一轮聊天）、groupId（同一对话）；只在建运行时写、缺了补
  const appendTo = (target, actor, runId, surface, step, onlyActor = false, link = {}) => {
    const s = read(target);
    if (onlyActor) s.runs = s.runs.filter((r) => r && r.actor === actor); // 分片只装一个人：防手写/迁移异常把别人的行带进来
    const t = now();
    s.runs = s.runs.filter((r) => t - Date.parse(r.startedAt) < KEEP_MS);
    let run = s.runs.find((r) => r.actor === actor && r.runId === runId);
    if (!run) {
      run = { actor, runId: clip(runId, 80), surface: clip(surface, 16) || null, ...(link.parentId ? { parentId: clip(link.parentId, 80) } : {}), ...(link.groupId ? { groupId: clip(link.groupId, 100) } : {}), startedAt: new Date(t).toISOString(), updatedAt: null, steps: [], ok: 0, fail: 0, costYuan: 0, ms: 0 };
      s.runs.push(run);
      const mine = s.runs.filter((r) => r.actor === actor);
      if (mine.length > KEEP_RUNS) { const drop = new Set(mine.slice(0, mine.length - KEEP_RUNS)); s.runs = s.runs.filter((r) => !drop.has(r)); }
    }
    if (!run.parentId && link.parentId) run.parentId = clip(link.parentId, 80);
    if (!run.groupId && link.groupId) run.groupId = clip(link.groupId, 100);
    if (run.steps.length < MAX_STEPS) {
      run.steps.push({ n: run.steps.length + 1, name: clip(step.name, 64), ok: !!step.ok, code: clip(step.code, 64), ms: Number(step.ms) || 0,
        units: Number(step.units) || 0, costYuan: Number(step.costYuan) || 0, at: new Date(t).toISOString() });
    }
    if (step.ok) run.ok += 1; else run.fail += 1;
    run.costYuan = Math.round((run.costYuan + (Number(step.costYuan) || 0)) * 1e6) / 1e6;
    run.ms += Number(step.ms) || 0;
    run.updatedAt = new Date(t).toISOString();
    return persistStateAtomic(target, s).ok !== false;
  };
  return {
    /** 追加一步；运行不存在就建（surface: chat / agent） */
    append({ actor, runId, surface, step, parentId = null, groupId = null } = {}) {
      if (!actor || !runId || !step) return false;
      try {
        if (!shardOn) {
          return withFileLock(file, () => appendTo(file, actor, runId, surface, step, false, { parentId, groupId }));
        }
        ensureMigrated(file);
        const target = runLedgerShardPath(file, actor);
        return withFileLock(target, () => appendTo(target, actor, runId, surface, step, true, { parentId, groupId }));
      } catch { return false; }
    },
    list({ actor = null, limit = 50, withSteps = false } = {}) {
      return readRuns(file, actor)
        .sort((a, b) => stamp(b.updatedAt || b.startedAt) - stamp(a.updatedAt || a.startedAt))
        // W3 判断留痕（2026-12-14，加性）：withSteps=true 时把步骤明细一并返回（默认仍只给 stepCount，旧调用方不变）。
        .slice(0, Math.max(1, Math.min(200, Number(limit) || 50))).map(({ steps, ...rest }) => withSteps ? { ...rest, steps, stepCount: steps.length } : ({ ...rest, stepCount: steps.length }));
    },
    get({ actor, runId }) {
      return readRuns(file, actor || null).find((r) => r.runId === runId && (!actor || r.actor === actor)) || null;
    },
  };
}

/** 把统一入口的 capability.invoked 事件接到运行账上（包一层 emit；原 emit 照常调用） */
export function traceEmit({ actor, runId, surface, ledger, emit = null, parentId = null, groupId = null } = {}) {
  return (event, data) => {
    if (event === 'capability.invoked' && data && ledger && runId) ledger.append({ actor, runId, surface, step: data, parentId, groupId });
    if (typeof emit === 'function') return emit(event, data);
    return undefined;
  };
}
