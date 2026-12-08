// 批次A 真实本地业务：整理并保存行动清单。
// handler 为幂等写（同一 task 结果可重复覆盖），safeRetry=true；operationId 稳定，异载荷冲突。
import { createHash } from 'node:crypto';
import { prepareRulePlan } from '../store/planDrafts.js';
import { completedPlanResult } from './taskProjection.js';
import { runOne } from './taskWorker.js';
import { dueOf } from './dueTime.js';

const hashOf = (s) => createHash('sha256').update(String(s)).digest('hex');

// P1 补写：任务行 due_at 生产写入（此前 plan/confirm 落库均不写 due_at，
// proactiveSpeak/brakePolicy/calendarRelationTime 等读端因此拿不到任务到期时间）。
// 口径：草案事项 when → dueOf（单一来源）→ 取最早有限 dueAt；全无时间 → null（不写，不编造）。
// DSH 2026-12-07 任务页精度：dueOf 的 precision 随 dueAt 一起写（day/slot/minute/week），
// 任务页按精度显示「全天/时段/具体时刻/周范围」，不把 day 精度的 09:00 当用户承诺时间。
export function earliestDueOf(draft) {
  const items = Array.isArray(draft && draft.items) ? draft.items : [];
  let best = null;
  for (const item of items) {
    if (!item || typeof item.when !== 'string' || !item.when.trim()) continue;
    const due = dueOf(item.when);
    if (due.dueAt !== null && (best === null || due.dueAt < best.dueAt)) best = due;
  }
  return best ? { dueAt: best.dueAt, precision: best.precision || null } : { dueAt: null, precision: null };
}

export function earliestDueAtOf(draft) {
  return earliestDueOf(draft).dueAt;
}

export function planTaskId(operationId) {
  return 'plan-' + hashOf('plan|' + operationId).slice(0, 16);
}

export function preview(text) {
  return prepareRulePlan(text);
}

// 幂等 handler：把结构化成果写进 result（同任务重复执行结果一致）
function planHandlerOf(gen, text) {
  return () => completedPlanResult(gen.draft, text);
}

// 显式恢复（断点续跑）：任务因进程在 Worker 认领前退出而停留 queued（或 running 且租约过期）时，
// 用 Worker 原子认领继续原任务；并发只认领一次；成功复用；未知 → needs_reconciliation 对账（不自动重试）。
export async function recoverPlan({ taskId, text, taskStore, actor }) {
  if (!taskId || !taskStore) return { ok: false, error: 'taskId/taskStore required' };
  const existed = taskStore.tasks.get(taskId);
  if (!existed) return { ok: false, error: 'task not found', status: 404 };
  if (text !== undefined && text !== null && (existed.description || '') !== text) {
    return { ok: false, conflict: true, error: 'conflict: same operationId with different payload' };
  }
  const baseText = text ?? existed.description ?? '';
  if (!baseText) return { ok: false, error: 'text required' };
  if (existed.status === 'succeeded') return { ok: true, task: existed, duplicate: true, executed: false, recovered: false };
  if (existed.status === 'needs_reconciliation') return { ok: false, task: existed, status: 'needs_reconciliation', error: 'task needs reconciliation' };
  if (!['queued', 'running'].includes(existed.status)) return { ok: false, task: existed, error: 'task in state ' + existed.status };
  const gen = prepareRulePlan(baseText, { historicalRecord: existed });
  if (!gen.ok) return { ok: false, error: gen.error };
  const r = await runOne(taskStore, planHandlerOf(gen, baseText), { workerId: 'plan-worker', taskId, now: Date.now });
  const t = taskStore.tasks.get(taskId);
  if (r.claimed && r.ok && t?.status === 'succeeded') return { ok: true, task: t, result: r.result, recovered: true, executed: true };
  if (r.claimed && !r.ok) return { ok: false, task: t, status: t?.status, receiptStatus: r.receiptStatus, error: r.error };
  if (t?.status === 'succeeded') return { ok: true, task: t, recovered: true, executed: false };
  return { ok: false, task: t, error: 'task in state ' + (t ? t.status : 'missing') };
}

// 幂等创建 + 执行。返回 {ok, task, result, duplicate, executed}
export async function executePlan({ text, operationId, taskStore, actor }) {
  if (!text || !operationId || !actor) return { ok: false, error: 'text/operationId/actor required' };
  const gen = prepareRulePlan(text);
  if (!gen.ok) return { ok: false, error: gen.error };
  const id = planTaskId(operationId);
  const existed = taskStore.tasks.get(id);
  if (existed) {
    if ((existed.description || '') !== text) {
      return { ok: false, conflict: true, error: 'conflict: same operationId with different payload' };
    }
    if (existed.status === 'succeeded') {
      // 同载荷重复：不重复执行，返回既有成果（幂等）
      return { ok: true, task: existed, duplicate: true, executed: false, error: null };
    }
    if (existed.status === 'needs_reconciliation') {
      return { ok: false, task: existed, duplicate: true, executed: false, error: 'task needs reconciliation' };
    }
    if (['queued', 'running'].includes(existed.status)) {
      // 断点自愈：上次进程在 Worker 认领前退出 → 原子续跑原任务（并发只认领一次）
      return recoverPlan({ taskId: id, text, taskStore, actor });
    }
    return { ok: false, task: existed, duplicate: true, executed: false, error: 'task in state ' + existed.status };
  }
  const created = taskStore.tasks.create({ id, name: gen.draft.title, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'], conversationId: null, createdAt: gen.draft.evidence.occurredAt });
  if (!created.ok) return { ok: false, error: created.error };
  // P1 补写：任务行 due_at + 精度（仅在有时间的草案上写；写失败仅缺该列，不改变创建结果）。
  const due = earliestDueOf(gen.draft);
  if (due.dueAt !== null) taskStore.tasks.update(id, { dueAt: due.dueAt, duePrecision: due.precision });
  // 幂等 handler：把结构化成果写进 result（同任务重复执行结果一致）
  const handler = planHandlerOf(gen, text);
  const r = await runOne(taskStore, handler, { workerId: 'plan-worker', taskId: id, operationId, now: Date.now });
  if (!r.claimed) return { ok: false, error: 'claim failed' };
  const t = taskStore.tasks.get(id);
  if (!r.ok) return { ok: false, task: t, status: r.status, receiptStatus: r.receiptStatus, error: r.error };
  return { ok: true, task: t, result: r.result, duplicate: created.created === false, executed: true };
}
