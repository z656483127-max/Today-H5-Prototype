// 运行账（cc 2026-12-10，底座第二期 · 每一步记账 + 可追踪）【L3 存储】
// 一次运行 = 一轮聊天（runId=turnId）或一个后台任务（runId=taskId）。统一入口每执行一步（能力调用）就追加一条：
// 能力名 / 成败 / 原因 code / 耗时 / 单位 / 费用 / 时间。管理平台按 runId 就能看到这次运行从头到尾用了什么、花了多少、卡在哪。
// 只记元数据（不存参数原文与结果正文，避免把他的内容二次落盘）；每人保留最近 200 次、7 天；注销清除见 ownerPurge。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';

const KEEP_RUNS = 200;
const KEEP_MS = 7 * 86400e3;
const MAX_STEPS = 60;
export function runLedgerPath(env = process.env) {
  return env.TOMORROW_RUN_LEDGER_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'run-ledger.json');
}
function read(file) {
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && s.version === 1 && Array.isArray(s.runs) ? s : { version: 1, runs: [] }; }
  catch { return { version: 1, runs: [] }; }
}
const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);

export function createRunLedger({ env = process.env, now = () => Date.now() } = {}) {
  const file = runLedgerPath(env);
  return {
    /** 追加一步；运行不存在就建（surface: chat / agent） */
    append({ actor, runId, surface, step } = {}) {
      if (!actor || !runId || !step) return false;
      try {
        return withFileLock(file, () => {
          const s = read(file);
          const t = now();
          s.runs = s.runs.filter((r) => t - Date.parse(r.startedAt) < KEEP_MS);
          let run = s.runs.find((r) => r.actor === actor && r.runId === runId);
          if (!run) {
            run = { actor, runId: clip(runId, 80), surface: clip(surface, 16) || null, startedAt: new Date(t).toISOString(), updatedAt: null, steps: [], ok: 0, fail: 0, costYuan: 0, ms: 0 };
            s.runs.push(run);
            const mine = s.runs.filter((r) => r.actor === actor);
            if (mine.length > KEEP_RUNS) { const drop = new Set(mine.slice(0, mine.length - KEEP_RUNS)); s.runs = s.runs.filter((r) => !drop.has(r)); }
          }
          if (run.steps.length < MAX_STEPS) {
            run.steps.push({ n: run.steps.length + 1, name: clip(step.name, 64), ok: !!step.ok, code: clip(step.code, 64), ms: Number(step.ms) || 0,
              units: Number(step.units) || 0, costYuan: Number(step.costYuan) || 0, at: new Date(t).toISOString() });
          }
          if (step.ok) run.ok += 1; else run.fail += 1;
          run.costYuan = Math.round((run.costYuan + (Number(step.costYuan) || 0)) * 1e6) / 1e6;
          run.ms += Number(step.ms) || 0;
          run.updatedAt = new Date(t).toISOString();
          return persistStateAtomic(file, s).ok !== false;
        });
      } catch { return false; }
    },
    list({ actor = null, limit = 50 } = {}) {
      return read(file).runs.filter((r) => !actor || r.actor === actor).sort((a, b) => Date.parse(b.updatedAt || b.startedAt) - Date.parse(a.updatedAt || a.startedAt))
        .slice(0, Math.max(1, Math.min(200, Number(limit) || 50))).map(({ steps, ...rest }) => ({ ...rest, stepCount: steps.length }));
    },
    get({ actor, runId }) { return read(file).runs.find((r) => r.actor === actor && r.runId === runId) || null; },
  };
}

/** 把统一入口的 capability.invoked 事件接到运行账上（包一层 emit；原 emit 照常调用） */
export function traceEmit({ actor, runId, surface, ledger, emit = null } = {}) {
  return (event, data) => {
    if (event === 'capability.invoked' && data && ledger && runId) ledger.append({ actor, runId, surface, step: data });
    if (typeof emit === 'function') return emit(event, data);
    return undefined;
  };
}
