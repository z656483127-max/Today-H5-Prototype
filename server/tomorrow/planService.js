// 批次A 真实本地业务：整理并保存行动清单。
// handler 为幂等写（同一 task 结果可重复覆盖），safeRetry=true；operationId 稳定，异载荷冲突。
import { createHash } from 'node:crypto';
import { generateChecklist } from './rules.js';
import { runOne } from './taskWorker.js';

const hashOf = (s) => createHash('sha256').update(String(s)).digest('hex');

export function planTaskId(operationId) {
  return 'plan-' + hashOf('plan|' + operationId).slice(0, 16);
}

export function preview(text) {
  return generateChecklist(text);
}

// 幂等创建 + 执行。返回 {ok, task, result, duplicate, executed}
export async function executePlan({ text, operationId, taskStore, actor }) {
  if (!text || !operationId || !actor) return { ok: false, error: 'text/operationId/actor required' };
  const gen = generateChecklist(text);
  if (!gen.ok) return { ok: false, error: gen.error };
  const id = planTaskId(operationId);
  const existed = taskStore.tasks.get(id);
  if (existed) {
    if ((existed.description || '') !== text) {
      return { ok: false, conflict: true, error: 'conflict: same operationId with different payload' };
    }
    // 同载荷重复：不重复执行，返回既有成果（幂等）
    const ok = existed.status === 'succeeded';
    return { ok, task: existed, duplicate: true, executed: false, error: ok ? null : 'task in state ' + existed.status };
  }
  const created = taskStore.tasks.create({ id, name: gen.draft.title, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'], conversationId: null });
  if (!created.ok) return { ok: false, error: created.error };
  // 幂等 handler：把结构化成果写进 result（同任务重复执行结果一致）
  const handler = () => ({ title: gen.draft.title, items: gen.draft.items, evidence: gen.draft.evidence, uncertainties: gen.draft.uncertainties, mode: gen.draft.mode, modeLabel: gen.draft.modeLabel, sourceText: text });
  const r = await runOne(taskStore, handler, { workerId: 'plan-worker', taskId: id, operationId, now: Date.now });
  if (!r.claimed) return { ok: false, error: 'claim failed' };
  const t = taskStore.tasks.get(id);
  if (!r.ok) return { ok: false, task: t, status: r.status, receiptStatus: r.receiptStatus, error: r.error };
  return { ok: true, task: t, result: r.result, duplicate: created.created === false, executed: true };
}
