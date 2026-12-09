// 后台任务·应用服务（cc 2026-12-08，AGENT-ROLES §9；对齐 Today `Agent` / `AgentList` / `SendMessageToAgent` / `StopAgent`）【L4】
// 主控（chat）派活 → 这里登记任务、经调度内核 runJob('task.run') 在后台跑任务执行者 → 跑完把结果作为一条助手消息写回派活的那个对话。
//   · 开关 TOMORROW_AGENT_TASKS（默认 0）：关着时主控看不到这组工具，这里也拒绝新建；
//   · 并发：每人同时在跑/排队最多 3 个（存储层判），内核车道 task 每人并行 2 个、全局 3 个；单个最长 10 分钟；
//   · 停止：只有他明确说停才停（主控工具 agent_task_stop / 页面 POST stop）；排队中的直接取消，在跑的发中止信号；
//   · 回报：结果由这里按模板写回原对话（确定性文字，不再调模型）——执行者自己不对用户说话；停止的不回报（主控当场已说）；
//   · 断点兜底：长时间没动静的在跑任务（进程重启丢了）在下一次列表/新建时标「中断」并回报，不自动重跑。
import { runJob } from '../kernel/scheduler.js';
import { createAgentTaskStore, ACTIVE_STATUSES } from '../agentTasks/store.js';
import { runAgentTask } from '../agentTasks/executor.js';
import { createMessageStore } from '../messageStore.js';
import { checkReport, appendVerifierLog } from '../readModels/verifier.js';
import { readAgentTaskBudget } from '../budget/agentTaskBudget.js';

// 检查员（A4，只记录）：开关 TOMORROW_VERIFIER=1 时，成功的后台任务交卷后抽查一次报告有没有依据
export const verifierEnabled = (env = process.env) => env.TOMORROW_VERIFIER === '1';

export const AGENT_TASK_TIMEOUT_MS = 10 * 60 * 1000;
export const agentTasksEnabled = (env = process.env) => env.TOMORROW_AGENT_TASKS === '1';

const controllers = new Map(); // actor|taskId → AbortController（本进程在跑的任务）
const ctlKey = (actor, taskId) => actor + '|' + taskId;

// 结果回到原对话的那条消息（确定性模板）
export function deliveryText(task) {
  if (task.status === 'succeeded' && task.result) {
    const src = (task.result.sources || []).map((s, i) => (i + 1) + '. ' + (s.title ? s.title + ' ' : '') + s.url).join('\n');
    return ['后台任务「' + task.name + '」做完了。', '', task.result.report || task.result.summary, ...(src ? ['', '来源：', src] : [])].join('\n').slice(0, 12000);
  }
  if (task.status === 'failed') return '后台任务「' + task.name + '」没做成：' + ((task.error && task.error.message) || '未知原因') + '。要的话我可以换个说法再派一次。';
  return null;
}

export function createAgentTaskService({ store = createAgentTaskStore(), messages = createMessageStore(), env = process.env, run = runAgentTask, executorDeps = {}, verifierDeps = {} } = {}) {
  const deliver = (actor, taskId) => {
    const got = store.get({ actor, taskId });
    if (!got.ok || got.task.delivered) return;
    const text = deliveryText(got.task);
    if (!text) return;
    const appended = messages.append({ actor, conversationId: got.task.conversationId || 'main', id: 'agent-task-' + taskId, role: 'assistant', text, mode: 'rule' });
    if (appended && appended.ok) store.markDelivered({ actor, taskId });
  };
  const sweep = (actor) => {
    const r = store.failStale({ actor });
    if (r.ok && r.failed) for (const t of store.list({ actor, status: 'failed', limit: 50 }).items || []) if (!t.delivered && t.error && t.error.code === 'interrupted') deliver(actor, t.taskId);
  };

  async function execute(actor, taskId, signal) {
    const started = store.transition({ actor, taskId, to: 'running' });
    if (!started.ok) return { ok: true, skipped: 'not_queued' }; // 排队时已被停
    const stop = new AbortController();
    controllers.set(ctlKey(actor, taskId), stop);
    try {
      const out = await run({ task: started.task, actor, env, store, signal: AbortSignal.any([signal, stop.signal]), ...executorDeps });
      const timedOut = signal.aborted && !stop.signal.aborted;
      const to = timedOut ? 'failed' : out.status;
      const patch = { usage: out.usage };
      if (to === 'succeeded') patch.result = out.result;
      else patch.error = timedOut ? { code: 'timeout', message: '超过 10 分钟没做完，先停了' } : out.error;
      const done = store.transition({ actor, taskId, to, patch });
      if (done.ok && to !== 'cancelled') deliver(actor, taskId);
      if (done.ok && to === 'succeeded' && verifierEnabled(env)) {
        // 后台跑，不等；失败只少一条检查记录
        runJob('verify.check', { actor, key: taskId, trigger: 'task.run', timeoutMs: 60000, env }, async (sig) => {
          const v = await checkReport({ report: out.result.report, evidence: out.evidence || [] }, { env, complete: verifierDeps.complete, signal: sig });
          appendVerifierLog({ actor, at: new Date().toISOString(), target: 'agent_task', taskId, sources: out.result.sources.length, verdict: v.ok ? v.verdict : null, error: v.ok ? null : v.code }, verifierDeps.filePath ? { filePath: verifierDeps.filePath } : {});
          return { ok: v.ok, code: v.ok ? undefined : v.code };
        }).catch(() => {});
      }
      return { ok: to === 'succeeded', code: to === 'succeeded' ? undefined : (patch.error && patch.error.code) };
    } catch (e) {
      store.transition({ actor, taskId, to: 'failed', patch: { error: { code: 'job_error', message: '执行出错：' + String((e && e.message) || e).slice(0, 160) } } });
      deliver(actor, taskId);
      return { ok: false, code: 'job_error' };
    } finally {
      controllers.delete(ctlKey(actor, taskId));
    }
  }

  // 按 taskId 或名字找（名字优先找在跑的，再找最近的）
  const resolve = (actor, ref) => {
    const list = store.list({ actor, limit: 50 });
    if (!list.ok) return list;
    const id = String((ref && (ref.taskId || ref.id)) || '').trim();
    const name = String((ref && ref.name) || '').trim();
    const t = (id && list.items.find((x) => x.taskId === id)) ||
      (name && (list.items.find((x) => x.name === name && ACTIVE_STATUSES.includes(x.status)) || list.items.find((x) => x.name === name))) || null;
    return t ? { ok: true, task: t } : { ok: false, code: 'agent_tasks.not_found', message: '没有找到这个后台任务' + (name ? '「' + name + '」' : '') };
  };

  return {
    enabled: () => agentTasksEnabled(env),
    create({ actor, conversationId = 'main', name, kind = 'generic', brief } = {}) {
      if (!agentTasksEnabled(env)) return { ok: false, code: 'agent_tasks.disabled', message: '后台任务功能没开' };
      sweep(actor);
      const created = store.create({ actor, conversationId, name, kind, brief });
      if (!created.ok) return created;
      const { taskId } = created.task;
      const job = runJob('task.run', { actor, key: taskId, trigger: 'chat', timeoutMs: AGENT_TASK_TIMEOUT_MS, env }, (signal) => execute(actor, taskId, signal));
      // 内核没让跑（预算不够等）：任务还在排队 → 标失败并回报，不留悬空
      job.then((r) => {
        if (r && (r.skipped === 'budget' || r.skipped === 'disabled')) {
          const f = store.transition({ actor, taskId, to: 'failed', patch: { error: { code: r.code || 'skipped', message: r.skipped === 'budget' ? '今天的额度用完了，任务没跑' : '后台任务没开' } } });
          if (f.ok) deliver(actor, taskId);
        }
      }, () => {});
      return { ok: true, task: created.task, job };
    },
    list({ actor, limit = 10 } = {}) {
      sweep(actor);
      return store.list({ actor, limit });
    },
    // 只读列表（AG-03，2026-12-09）：读路径不写——不跑断点兜底 sweep，因而不会改 agent-tasks.json、
    // 也不会给用户发「任务中断」消息。影子/导出/主控上下文这类「读输入」必须走这里；
    // 交互列表（页面 GET / 主控工具 / 派活前）仍走 list，保留既有中断补投。
    listReadOnly({ actor, limit = 10 } = {}) {
      return store.list({ actor, limit });
    },
    get({ actor, taskId } = {}) { return store.get({ actor, taskId }); },
    message({ actor, taskId, name, text } = {}) {
      const found = resolve(actor, { taskId, name });
      if (!found.ok) return found;
      return store.appendInput({ actor, taskId: found.task.taskId, text });
    },
    stop({ actor, taskId, name } = {}) {
      const found = resolve(actor, { taskId, name });
      if (!found.ok) return found;
      const t = found.task;
      if (!ACTIVE_STATUSES.includes(t.status)) return { ok: false, code: 'agent_tasks.finished', message: '「' + t.name + '」已经结束了（' + t.status + '）' };
      const ctl = controllers.get(ctlKey(actor, t.taskId));
      const r = store.transition({ actor, taskId: t.taskId, to: 'cancelled', patch: { error: { code: 'cancelled', message: '按你的要求停了' } } });
      if (ctl) ctl.abort();
      return r;
    },
  };
}

let shared = null;
export function agentTaskService() { return shared || (shared = createAgentTaskService()); }

// 「导出我的数据」用的预算账本只读快照（cc 复核 ③，2026-12-08）：导出合同只读、不建账、不对账，
// 所以这里走 budget 层的只读读口（不调 agentTaskBudgetStatus 的对账写盘路径）。
// 读失败抛错，由导出入口按既有 fail-closed 处理（不返回半成品）。
export function agentTaskBudgetSnapshot({ actor, env = process.env } = {}) {
  const result = readAgentTaskBudget({ actor, env });
  if (!result || !result.ok) {
    throw Object.assign(new Error((result && result.message) || 'agent task budget unavailable'), {
      code: (result && result.code) || 'agent_task_budget.storage_error',
    });
  }
  return result;
}

// 主控上下文用：在跑的 + 最近 24 小时结束的（简短）
// 只读（AG-03，2026-12-09）：走 listReadOnly，不触发断点兜底 sweep——读输入不得写 agent-tasks.json / 发中断消息。
export function agentTaskContextText(actor, { service = agentTaskService(), nowMs = Date.now() } = {}) {
  if (!service.enabled()) return '';
  const list = typeof service.listReadOnly === 'function'
    ? service.listReadOnly({ actor, limit: 10 })
    : service.list({ actor, limit: 10 });
  if (!list.ok) return '';
  const recent = list.items.filter((t) => ACTIVE_STATUSES.includes(t.status) || nowMs - Date.parse(t.finishedAt || t.updatedAt) < 24 * 3600 * 1000).slice(0, 5);
  if (!recent.length) return '';
  const label = { queued: '排队中', running: '进行中', succeeded: '已完成', failed: '失败', cancelled: '已停止' };
  return '【后台任务】（你派出去的，结果会自动发到派活的对话里）\n' + recent.map((t) => '- 「' + t.name + '」' + label[t.status] +
    (t.status === 'succeeded' && t.result ? '：' + t.result.summary.slice(0, 80) : t.status === 'failed' && t.error ? '：' + t.error.message.slice(0, 60) : '')).join('\n');
}
