// store/sourceRuns.js —— 采集运行台账 sourceRuns（G3 链路① P0-2，2026-12-11）
//
// Today 08_L5 §3.1：每个源跑一次任务，留 taskId · traceId · iterations · toolCalls ·
// candidatesFound · outcomeSummary 六字段。本模块只由写入口（collect/index.runCollectTypes）
// 在开关 TOMORROW_SOURCE_RUNS=1 时调用；GET 探测（collect/status）只读不在本表写。
// 迁移：049_source_runs.sql（tomorrow_source_runs）。
import { randomUUID } from 'node:crypto';
import { ensureSqlite } from './sqlite.js';

export const SOURCE_RUN_STATUSES = Object.freeze(['succeeded', 'failed', 'partial']);
const text = (value, max = 200) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const int = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
const failure = () => ({ ok: false, code: 'source_runs.storage_error', message: '采集运行台账暂时不可用' });

export function recordSourceRun(input = {}) {
  const actor = text(input.actor);
  const sourceId = text(input.sourceId);
  if (!actor || !sourceId) return { ok: false, code: 'source_runs.invalid_input', message: 'actor/sourceId 必填' };
  const status = SOURCE_RUN_STATUSES.includes(input.status) ? input.status : 'failed';
  const now = Number.isFinite(Number(input.now)) ? Number(input.now) : Date.now();
  const finishedAt = text(input.finishedAt, 40) ?? new Date(now).toISOString();
  const startedAt = text(input.startedAt, 40) ?? finishedAt;
  const run = {
    runId: 'srcrun-' + randomUUID(),
    actor,
    sourceId,
    taskId: text(input.taskId, 512),
    traceId: text(input.traceId, 200),
    iterations: int(input.iterations),
    toolCalls: int(input.toolCalls),
    candidatesFound: int(input.candidatesFound),
    outcomeSummary: text(input.outcomeSummary, 2000),
    status,
    error: text(input.error, 2000),
    startedAt,
    finishedAt,
    createdAt: new Date(now).toISOString(),
  };
  try {
    ensureSqlite().prepare(`INSERT INTO tomorrow_source_runs
      (run_id, actor, source_id, task_id, trace_id, iterations, tool_calls, candidates_found,
       outcome_summary, status, error, started_at, finished_at, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(run.runId, run.actor, run.sourceId, run.taskId, run.traceId, run.iterations, run.toolCalls,
        run.candidatesFound, run.outcomeSummary, run.status, run.error, run.startedAt, run.finishedAt, run.createdAt);
    return { ok: true, run };
  } catch { return failure(); }
}

export function listSourceRuns({ actor, sourceId = null, limit = 5 } = {}) {
  if (!text(actor) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    return { ok: false, code: 'source_runs.invalid_input', message: 'actor/limit 无效' };
  }
  try {
    const rows = text(sourceId)
      ? ensureSqlite().prepare(`SELECT * FROM tomorrow_source_runs WHERE actor=? AND source_id=? ORDER BY created_at DESC LIMIT ?`)
        .all(actor, sourceId, limit)
      : ensureSqlite().prepare(`SELECT * FROM tomorrow_source_runs WHERE actor=? ORDER BY created_at DESC LIMIT ?`)
        .all(actor, limit);
    return { ok: true, items: rows.map((row) => ({
      runId: row.run_id, actor: row.actor, sourceId: row.source_id, taskId: row.task_id ?? null,
      traceId: row.trace_id ?? null, iterations: row.iterations, toolCalls: row.tool_calls,
      candidatesFound: row.candidates_found, outcomeSummary: row.outcome_summary ?? null,
      status: row.status, error: row.error ?? null, startedAt: row.started_at,
      finishedAt: row.finished_at, createdAt: row.created_at,
    })) };
  } catch { return failure(); }
}
