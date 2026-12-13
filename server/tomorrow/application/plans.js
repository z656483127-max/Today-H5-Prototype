import { createHash } from 'node:crypto';
import { storeForOwner, ownedOperationId } from '../authn/ownerStore.js';
import { acceptConfiguredRun, cancelRun, confirmRun, questionsOf, runIdOf } from '../runService.js';
import { createMessageStore, validMessageKey } from '../messageStore.js';
import { recordPlanConfirmed } from '../../store/eventCommands.js';

function messageFailure(result) {
  return { status: result.code === 'messages.conflict' ? 409 : 503, body: result };
}

export async function previewPlan(actor, input, signal) {
  if (Object.keys(input).some(k => !['text', 'operationId', 'memoryRefs', 'conversationId', 'turnId'].includes(k))) {
    return { status: 400, body: { object: 'error', code: 'demo.invalid_input', message: '只接受文本、操作ID和显式引用；模式由服务端决定' } };
  }
  const { conversationId, turnId, text, memoryRefs } = input;
  const scoped = 'conversationId' in input || 'turnId' in input;
  if (scoped && (!validMessageKey(conversationId) || typeof turnId !== 'string' ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(turnId) || 'operationId' in input)) {
    return { status: 400, body: { ok: false, code: 'demo.invalid_input', message: '会话草案需要合法的会话和轮次编号' } };
  }
  const operationId = scoped
    ? 'plan-' + createHash('sha256').update(JSON.stringify([actor, conversationId, turnId])).digest('hex')
    : ownedOperationId(actor, input.operationId);
  const messages = scoped ? createMessageStore() : null;
  if (messages) {
    if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
      return { status: 400, body: { ok: false, code: 'demo.invalid_input', message: '草案需要一段有效原话' } };
    }
    const claim = messages.append({ actor, conversationId, id: 'user-' + turnId, role: 'user', text, planRunId: runIdOf(operationId) });
    if (!claim.ok) return messageFailure(claim);
  }
  const mode = process.env.TOMORROW_PLANNER_MODE || 'rule';
  const r = await acceptConfiguredRun(storeForOwner(actor), { text, operationId, actor, memoryRefs, signal, mode });
  if (!r.ok) return { status: r.status || 500, body: { ok: false, object: 'error', code: r.code || 'run.preview_failed', message: r.error, mode } };
  if (messages) {
    const saved = messages.append({ actor, conversationId, id: 'assistant-' + turnId, role: 'assistant',
      text: '行动草案：' + (r.draft.title || '行动清单'), planRunId: r.run.id });
    if (!saved.ok) return messageFailure(saved);
  }
  const questions = questionsOf(r.draft);
  return { status: 200, body: { object: 'run', runId: r.run.id, operationId: r.run.operationId, run: r.run, draft: r.draft,
    draftVersion: r.draftVersion, duplicate: !!r.duplicate, questions, outcome: questions.length ? 'ask' : null, mode: r.mode } };
}

export async function decidePlan(actor, input) {
  const store = storeForOwner(actor);
  const runId = typeof input.runId === 'string' ? input.runId :
    (typeof input.operationId === 'string' ? store.runs.getByOperation(ownedOperationId(actor, input.operationId))?.id : null);
  if (!runId) return { status: 404, body: { object: 'error', code: 'demo.not_found', message: 'run not found' } };
  const rejected = input.decision === 'rejected';
  // R1（2026-12-13 DSH）：取消（rejected）与确认一样必须带草案版本，并由存储层原子核对；
  // 否则旧页面拿旧版本也能把新草稿取消掉（Codex 交接单问题 1）。
  if (rejected && !Number.isInteger(input.draftVersion)) {
    return { status: 400, body: { object: 'error', code: 'demo.invalid_input', message: '取消草稿需要 draftVersion（当前草案版本）' } };
  }
  const r = rejected ? cancelRun(store, { runId, actor, draftVersion: input.draftVersion }) : await confirmRun(store, { runId, actor, draftVersion: input.draftVersion });
  if (!r.ok) return { status: r.status || 500, body: { object: 'error', code: r.code || 'run.confirm_failed', message: r.error,
    ...(r.candidateAdmission ? { ok: false, reasonCode: r.reasonCode, taskCommitted: !!r.taskCommitted,
      taskId: r.taskId, runId, candidateAdmission: r.candidateAdmission } : {}) } };
  if (rejected) return { status: 200, body: { object: 'run', decision: 'rejected', executed: false, run: r.run } };
  if (r.task?.id) {
    // The execution receipt is authoritative even if event provenance cannot be saved.
    try { recordPlanConfirmed({ actor, run: r.run, task: r.task }); } catch {}
  }
  return { status: 200, body: { object: 'task', runId, taskId: r.task?.id, task: r.task, run: r.run, draftVersion: r.run.draftVersion,
    duplicate: !!r.duplicate, auditWarnings: r.auditWarnings || [], mode: r.run.plannerMode,
    ...(r.siblingTaskIds ? { siblingTaskIds: r.siblingTaskIds } : {}),
    ...(r.candidateAdmission ? { candidateAdmission: r.candidateAdmission } : {}) } };
}
