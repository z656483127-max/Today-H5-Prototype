// TM2 最小切片：Run 受理（幂等/异载荷 409/取消/失败重试/刷新恢复）。
// 对象 ID 冻结：runId = 'run-' + hash(operationId) 前16；taskId 复用 planService.planTaskId(operationId)。
// 唯一写入位置：runs 表由本服务写；tasks 表由 planService/worker 写；两者以 operationId 关联，互不覆盖。
import { createHash } from 'node:crypto';
import { createMemoryStore } from './memory.js';
import { normalizeMemoryRefs, resolveMemoryRefs, withMemoryDraft } from './memoryContext.js';
import { generateChecklist } from './rules.js';
import { runOne } from './taskWorker.js';
import { planTaskId } from './planService.js';
import { isCancelled, markCancelled, clearCancelled, accumulatedOf, fullTextOf } from './runStream.js';

const hashOf = (s) => createHash('sha256').update(String(s)).digest('hex');
export const RUN_STATUSES = ['accepted', 'previewing', 'awaiting_confirm', 'executing', 'succeeded', 'failed', 'cancelled'];

export function runIdOf(operationId) {
  return 'run-' + hashOf('run|' + operationId).slice(0, 16);
}
export function payloadHashOf(text, refs = []) {
  return hashOf('payload|' + String(text).trim() + (refs.length ? '|memory:' + JSON.stringify(refs) : ''));
}

// 受理：同 operationId 同载荷 → 返回既有 run（幂等）；异载荷 → conflict 409。
export function acceptRun(taskStore, { text, operationId, actor, memoryRefs = [], memoryStore = createMemoryStore() }) {
  if (!text || !operationId || !actor) return { ok: false, status: 400, error: 'text/operationId/actor required' };
  const body = String(text).trim();
  if (!body) return { ok: false, status: 400, error: 'empty text' };
  let refs;
  try { refs = normalizeMemoryRefs(memoryRefs); } catch(e) { return {ok:false,status:400,error:e.message}; }
  const payloadHash = payloadHashOf(body, refs);
  const existed = taskStore.runs.getByOperation(operationId);
  if (existed) {
    // Codex P1：对象归属——同一 operationId 被另一 actor 复用时不得当幂等处理；不携带他人 Run 元数据
    if (existed.actor !== actor) return { ok: false, status: 403, forbidden: true, error: 'operationId owned by another actor' };
    if (existed.payloadHash !== payloadHash) return { ok: false, status: 409, conflict: true, error: 'conflict: same operationId with different payload', run: existed };
    // 自审修复：重复受理必须同样返回 draft（否则客户端拿不到预览→误判「未识别出事项」回退聊天）
    const context = resolveMemoryRefs(actor, refs, memoryStore);
    if (!context.ok) return context;
    const dupGen = generateChecklist(body);
    if (dupGen.ok) dupGen.draft = withMemoryDraft(dupGen.draft, context.facts);
    return { ok: true, duplicate: true, run: existed, draft: dupGen.ok ? dupGen.draft : null };
  }
  const context = resolveMemoryRefs(actor, refs, memoryStore);
  if (!context.ok) return context;
  const gen = generateChecklist(body);
  if (gen.ok) gen.draft = withMemoryDraft(gen.draft, context.facts);
  if (!gen.ok) return { ok: false, status: 400, error: gen.error };
  const id = runIdOf(operationId);
  taskStore.runs.create({ id, operationId, actor, text: body, payloadHash, memoryRefs:refs, status: 'previewing' });
  return { ok: true, duplicate: false, run: taskStore.runs.get(id), draft: gen.draft };
}

// 需要补问：草案里有待确认项时返回问题列表（不落库，仅推导）。
export function questionsOf(draft) {
  const un = (draft && draft.uncertainties) || [];
  const items = (draft && draft.items) || [];
  const confirmNeeded = items.filter((i) => i.confirmNeeded).map((i) => i.what);
  return [...un, ...confirmNeeded.map((w) => '「' + w + '」的具体时间？')];
}

// 确认 → 执行：状态机 previewing/awaiting_confirm → executing → succeeded/failed。
// 幂等：run 已 succeeded 则直接返回（不重复执行）。
export async function confirmRun(taskStore, { runId, actor, workerId = 'run-worker', memoryStore = createMemoryStore() }) {
  const run = taskStore.runs.get(runId);
  if (!run || run.actor !== actor || run.status === 'succeeded') return confirmRunCore(taskStore,{runId,actor,workerId});
  const refs = run.memoryRefs || [];
  return memoryStore.withReferences(actor,refs,async()=>{
    const context = resolveMemoryRefs(actor,refs,memoryStore);
    if (!context.ok) return context;
    return confirmRunCore(taskStore,{runId,actor,workerId,validateContext:()=>resolveMemoryRefs(actor,refs,memoryStore)});
  });
}

async function confirmRunCore(taskStore, { runId, actor, workerId, validateContext }) {
  const run = taskStore.runs.get(runId);
  if (!run) return { ok: false, status: 404, error: 'run not found' };
  if (run.actor !== actor) return { ok: false, status: 403, error: 'not run owner' };
  if (run.status === 'cancelled') return { ok: false, status: 409, error: 'run cancelled' };
  if (run.status === 'succeeded') {
    const t = run.taskId ? taskStore.tasks.get(run.taskId) : null;
    return { ok: true, duplicate: true, run, task: t };
  }
  if (run.status === 'executing') return { ok: false, status: 409, error: 'run already executing' };
  const taskId = planTaskId(run.operationId);
  taskStore.runs.updateStatus({ id: runId, status: 'executing', taskId });
  // 协作式取消点：executing 窗口内允许 cancelRun 抢占 → 停止产出（不建任务、不执行）
  await new Promise((r) => setImmediate(r));
  if (isCancelled(runId) || (taskStore.runs.get(runId) || {}).status === 'cancelled') {
    return { ok: false, status: 409, error: 'run cancelled', run: taskStore.runs.get(runId) };
  }
  if (validateContext) {
    const context = validateContext();
    if (!context.ok) { taskStore.runs.updateStatus({id:runId,status:'previewing',error:context.error}); return context; }
  }
  const gen = generateChecklist(run.text);
  const draft = gen.ok ? gen.draft : null;
  const existingTask = taskStore.tasks.get(taskId);
  if (!existingTask) {
    taskStore.tasks.create({ id: taskId, name: (draft && draft.title) || '行动清单', description: run.text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'], conversationId: null });
  }
  const handler = () => ({ title: draft && draft.title, items: (draft && draft.items) || [], evidence: draft && draft.evidence, uncertainties: (draft && draft.uncertainties) || [], mode: draft && draft.mode, modeLabel: draft && draft.modeLabel, sourceText: run.text, runId, memoryRefs:run.memoryRefs || [] });
  const r = await runOne(taskStore, handler, { workerId, taskId, operationId: run.operationId, now: Date.now });
  const task = taskStore.tasks.get(taskId);
  if (!r.claimed && !r.ok) {
    // 任务已完成过（幂等）或不可认领
    if (task && task.status === 'succeeded') {
      taskStore.runs.updateStatus({ id: runId, status: 'succeeded', resultRef: taskId });
      return { ok: true, duplicate: true, run: taskStore.runs.get(runId), task };
    }
  }
  if (!r.ok) {
    taskStore.runs.updateStatus({ id: runId, status: 'failed', error: r.error || 'execute failed' });
    return { ok: false, status: 500, run: taskStore.runs.get(runId), task, error: r.error };
  }
  taskStore.runs.updateStatus({ id: runId, status: 'succeeded', resultRef: taskId });
  return { ok: true, run: taskStore.runs.get(runId), task };
}

// 取消：仅 previewing/awaiting_confirm/executing 可取消；已终态 → 409。
export function cancelRun(taskStore, { runId, actor }) {
  const run = taskStore.runs.get(runId);
  if (!run) return { ok: false, status: 404, error: 'run not found' };
  if (run.actor !== actor) return { ok: false, status: 403, error: 'not run owner' };
  if (run.status === 'cancelled') { markCancelled(runId); return { ok: true, duplicate: true, run }; } // 幂等
  if (run.status === 'succeeded' || run.status === 'failed') {
    return { ok: false, status: 409, error: 'run already finished: ' + run.status };
  }
  taskStore.runs.updateStatus({ id: runId, status: 'cancelled' });
  markCancelled(runId); // executing 中取消：流式产出在下一个 chunk 前停止
  return { ok: true, run: taskStore.runs.get(runId) };
}

// 失败重试：仅 failed 可重试 → 回到 previewing（不自动执行）。
export function retryRun(taskStore, { runId, actor }) {
  const run = taskStore.runs.get(runId);
  if (!run) return { ok: false, status: 404, error: 'run not found' };
  if (run.actor !== actor) return { ok: false, status: 403, error: 'not run owner' };
  if (run.status !== 'failed') return { ok: false, status: 409, error: 'only failed run can retry, current: ' + run.status };
  taskStore.runs.updateStatus({ id: runId, status: 'previewing', error: null });
  clearCancelled(runId); // 重试后允许重新流式/确认
  return { ok: true, run: taskStore.runs.get(runId) };
}

// 断连读回：status（DB）+ 已累积内容（进程内登记）+ draft（规则再生）。
// 进程内无累积时按规则确定性重放全文（replayed=true）：同 runId 内容恒定，
// 客户端刷新后可续接，不从头开始。
export function readbackRun(taskStore, { runId, actor, memoryStore = createMemoryStore() } = {}) {
  const run = taskStore.runs.get(runId);
  if (!run) return { ok: false, status: 404, error: 'run not found' };
  // Codex P1：逐对象归属——传入 actor 时必须核对 run.actor
  if (actor !== undefined && actor !== null && run.actor !== actor) {
    return { ok: false, status: 403, error: 'not run owner', run };
  }
  const gen = generateChecklist(run.text);
  const draft = gen.ok ? gen.draft : null;
  const context = resolveMemoryRefs(run.actor,run.memoryRefs || [],memoryStore);
  if (!context.ok) return context;
  const contextualDraft = withMemoryDraft(draft,context.facts);
  const liveAcc = accumulatedOf(runId);
  let stream;
  if (liveAcc) {
    stream = { status: liveAcc.done ? 'done' : 'streaming', chunks: liveAcc.chunks, text: liveAcc.text, replayed: false };
  } else if (draft) {
    stream = { status: 'idle', chunks: 0, text: fullTextOf(run, draft), replayed: true };
  } else {
    stream = { status: 'idle', chunks: 0, text: '', replayed: true };
  }
  return { ok: true, run, draft:contextualDraft, stream };
}
