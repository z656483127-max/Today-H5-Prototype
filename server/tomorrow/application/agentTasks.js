// 后台任务·应用服务（cc 2026-12-08，AGENT-ROLES §9；对齐 Today `Agent` / `AgentList` / `SendMessageToAgent` / `StopAgent`）【L4】
// 主控（chat）派活 → 这里登记任务、经调度内核 runJob('task.run') 在后台跑任务执行者 → 跑完把结果作为一条助手消息写回派活的那个对话。
//   · 开关 TOMORROW_AGENT_TASKS（默认 0）：关着时主控看不到这组工具，这里也拒绝新建；
//   · 并发：每人同时在跑/排队最多 3 个（存储层判），内核车道 task 每人并行 2 个、全局 3 个；单个最长 10 分钟；
//   · 停止：只有他明确说停才停（主控工具 agent_task_stop / 页面 POST stop）；排队中的直接取消，在跑的发中止信号；
//   · 回报：结果由这里按模板写回原对话（确定性文字，不再调模型）——执行者自己不对用户说话；停止的不回报（主控当场已说）；
//   · 断点降级路径：长时间没动静的在跑任务（进程重启丢了）在下一次列表/新建时标「中断」并回报，不自动重跑。
import { runJob } from '../kernel/scheduler.js';
import { createAgentTaskStore, ACTIVE_STATUSES, WAITING_STATUSES, MAX_TASKS_PER_ACTOR, trimCheckpoint } from '../agentTasks/store.js';
import { runAgentTask } from '../agentTasks/executor.js';
import { createTaskWorkspace } from '../agentTasks/workspace.js';
import { runtimeV1Enabled, invoke } from '../runtime/registry.js';
import { defaultCatalogOnce, agentToolRunners } from '../runtime/catalog.js';
import { createCapUsage } from '../runtime/capUsage.js';
import { createRunLedger, traceEmit } from '../runtime/runLedger.js';
import { createMessageStore } from '../messageStore.js';
import { checkReport, appendVerifierLog } from '../readModels/verifier.js';
import { readAgentTaskBudget } from '../budget/agentTaskBudget.js';
// G4 治理（2026-12-11）：按账号灰度的统一读法（全关/白名单/全开）；不配 TOMORROW_FLAG_ROLLOUT 时行为逐字不变
import { flagEnabled } from '../contracts/flagRollout.js';

// 检查员（A4，只记录）：开关 TOMORROW_VERIFIER=1 时，成功的后台任务交卷后抽查一次报告有没有依据
export const verifierEnabled = (env = process.env) => env.TOMORROW_VERIFIER === '1';

export const AGENT_TASK_TIMEOUT_MS = 10 * 60 * 1000;
export const AGENT_TASK_STATUS_LABEL = Object.freeze({ queued: '排队中', planning: '在想怎么做', running: '进行中', pending_user_answer: '等你回答', succeeded: '已完成', failed: '失败', cancelled: '已停止' });
// actor 可选：带身份时按账号灰度（白名单），不带时沿用原 env 语义（如 app/api/chat/route.js 的入口判定）
export const agentTasksEnabled = (env = process.env, actor = null) => flagEnabled('TOMORROW_AGENT_TASKS', { env, actor });

// R4（2026-12-13 DSH）：列表截断不能把「等你回答」藏掉（Codex 交接单问题 4）。
// 优先返回所有未结束任务（ACTIVE_STATUSES，含 pending_user_answer），再按更新时间补最近已结束任务。
export function prioritizeAgentTasks(items = [], limit = 20) {
  const list = Array.isArray(items) ? items.slice() : [];
  const rank = (t) => (t && ACTIVE_STATUSES.includes(t.status) ? 0 : 1);
  const time = (t) => Date.parse((t && (t.updatedAt || t.createdAt)) || '') || 0;
  list.sort((a, b) => rank(a) - rank(b) || time(b) - time(a));
  return list.slice(0, Math.max(0, Number(limit) || 0));
}

const controllers = new Map(); // actor|taskId → AbortController（本进程在跑的任务）
const ctlKey = (actor, taskId) => actor + '|' + taskId;

// 结果回到原对话的那条消息（确定性模板）
// 手机上一长串网址没法看（12-10 展示前真机走查）：正文里的网址换成「（域名）」，来源列表写「标题 · 域名」
const DELIVERY_URL_RE = /https?:\/\/[^\s<>"'）)\]】，。；、]+/g;
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
export function deliveryText(task) {
  if (task.status === 'succeeded' && task.result) {
    const src = (task.result.sources || []).slice(0, 5).map((s, i) => (i + 1) + '. ' + (s.title ? s.title : '') + (hostOf(s.url) ? (s.title ? ' · ' : '') + hostOf(s.url) : '')).join('\n');
    const body = String(task.result.report || task.result.summary || '').replace(DELIVERY_URL_RE, (u) => (hostOf(u) ? '（' + hostOf(u) + '）' : '')).replace(/[，,、]?\s*仅见标题/g, '').replace(/[（(]\s*[）)]/g, ''); // 模型自注的「仅见标题」对用户是噪音
    return ['后台任务「' + task.name + '」做完了。', '', body, ...(src ? ['', '来源：', src] : [])].join('\n').slice(0, 12000);
  }
  if (task.status === 'failed') return '后台任务「' + task.name + '」没做成：' + ((task.error && task.error.message) || '未知原因') + '。要的话我可以换个说法再派一次。';
  return null;
}

// 停下来等他回答时发到原对话的那条（确定性模板；他直接在对话里回答，主控用 agent_task_message 转给任务）
export function questionText(task) {
  const q = task && task.question;
  if (!q || !q.text) return null;
  return ['后台任务「' + task.name + '」需要你定一下：', q.text, ...(q.options && q.options.length ? ['（可以选：' + q.options.join(' / ') + '）'] : []), '直接回我就行，我转给它接着做。'].join('\n');
}

// 底座第一期（TOMORROW_RUNTIME_V1=1）：后台执行者的工具（搜索/读网页/查记忆）也走统一入口——同一套开关/参数/每日上限/超时/记账/留痕；
// 入口按工具名包一层，执行器仍是原来的默认实现；关 = 原样。测试/测评注入了 tools 时不包。
export function runtimeAgentTools({ actor, env = process.env, usage = null, emit = null, runners = null, runId = null, ledger = null, parentId = null, groupId = null } = {}) {
  if (!runtimeV1Enabled(env)) return null;
  const impl = runners || agentToolRunners({ actor, env });
  const capUsage = usage || createCapUsage({ env });
  const runLedger = ledger || createRunLedger({ env });
  let step = 0;
  const traced = traceEmit({ actor, runId, surface: 'agent', ledger: runLedger, emit, parentId, groupId }); // 第二期：每一步进运行账（runId=taskId）
  return Object.fromEntries(Object.keys(impl).map((name) => [name, (args, { signal } = {}) => invoke(defaultCatalogOnce(), name, args, {
    actor, surface: 'agent', signal, env, usage: capUsage, runId, step: ++step, emit: traced, runners: { [name]: (a, c) => impl[name](a, { signal: c.signal }) },
  })]));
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
    if (r.ok && r.failed) for (const t of store.list({ actor, status: 'failed', limit: 50 }).items || []) if (!t.delivered && t.error && ['interrupted', 'no_answer'].includes(t.error.code)) deliver(actor, t.taskId);
  };
  const ask = (actor, task) => {
    const text = questionText(task);
    if (text) messages.append({ actor, conversationId: task.conversationId || 'main', id: 'agent-task-' + task.taskId + '-ask-' + ((task.question && task.question.n) || 1), role: 'assistant', text, mode: 'rule' });
  };

  async function execute(actor, taskId, signal, { resume = null } = {}) {
    // 新任务先进 planning（想怎么做），第一次动手才进 running；接着做的（他回答了）直接 running
    const started = store.transition({ actor, taskId, to: resume ? 'running' : 'planning' });
    if (!started.ok) return { ok: true, skipped: 'not_queued' }; // 排队时已被停
    const stop = new AbortController();
    controllers.set(ctlKey(actor, taskId), stop);
    const onPhase = (phase) => { if (phase === 'running' && !resume) store.transition({ actor, taskId, to: 'running' }); };
    // E1（2026-12-11）：每次运行一个独立临时工作区（对齐 Today task-agent-runs/<uuid>/work）。
    // 生命周期绑在服务端 run 上（客户端断开不影响），finally 里清理；建不出来就照常跑——工作区是附加物，不是执行前提。
    let workspace = null;
    try {
      const opened = createTaskWorkspace({ taskId, actor, env });
      workspace = opened && opened.ok ? opened.workspace : null;
    } catch { workspace = null; }
    try {
      const wrapped = executorDeps.tools ? null : runtimeAgentTools({ actor, env, runId: taskId, parentId: started.task.originTurnId || null, groupId: started.task.conversationId || null });
      const out = await run({ task: started.task, actor, env, store, signal: AbortSignal.any([signal, stop.signal]), resume, onPhase, ...(workspace ? { workspace } : {}), ...executorDeps, ...(wrapped ? { tools: wrapped } : {}) });
      const timedOut = signal.aborted && !stop.signal.aborted;
      if (!timedOut && out.status === 'pending_user_answer') {
        // 停下来等他回答：存执行现场，把问题发到原对话；这次作业到此结束（不占车道等人）
        const checkpoint = trimCheckpoint(out.checkpoint && out.checkpoint.messages);
        const waited = store.transition({ actor, taskId, to: 'pending_user_answer', patch: { question: out.question, usage: out.usage,
          checkpoint: checkpoint ? { ...out.checkpoint, messages: checkpoint } : null } });
        if (waited.ok) {
          if (!checkpoint) { // 现场太大存不下：照实收尾，不留一个回答了也接不上的任务
            const f = store.transition({ actor, taskId, to: 'failed', patch: { error: { code: 'checkpoint_too_large', message: '查的东西太多，停下来问你之后接不上了；要的话把条件说全我重新派' } } });
            if (f.ok) deliver(actor, taskId);
            return { ok: false, code: 'checkpoint_too_large' };
          }
          ask(actor, waited.task);
        }
        return { ok: true, waiting: true };
      }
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
      // 结束清理：成功 / 失败 / 停止 / 停下来等他回答，都删掉这次运行的工作区（清理失败由过期清扫兜底）。
      if (workspace) { try { workspace.cleanup(); } catch { /* 已有过期清扫兜底，不挡任务收尾 */ } }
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

  // 排一次执行（新派的 / 他回答后接着做的）；内核没让跑（预算不够等）→ 标失败并回报，不留悬空
  const enqueue = (actor, taskId, { trigger = 'chat', resume = null } = {}) => {
    const job = runJob('task.run', { actor, key: taskId, trigger, timeoutMs: AGENT_TASK_TIMEOUT_MS, env }, (signal) => execute(actor, taskId, signal, { resume }));
    job.then((r) => {
      if (r && (r.skipped === 'budget' || r.skipped === 'disabled')) {
        const f = store.transition({ actor, taskId, to: 'failed', patch: { error: { code: r.code || 'skipped', message: r.skipped === 'budget' ? '今天的额度用完了，任务没跑' : '后台任务没开' } } });
        if (f.ok) deliver(actor, taskId);
      }
    }, () => {});
    return job;
  };

  // 他回答了：等回答 → 排队，带上执行现场接着做（回答已经作为补充输入记下）
  const resumeTask = (actor, taskId) => {
    const cp = store.checkpoint({ actor, taskId });
    if (!cp.ok) return cp;
    if (!cp.checkpoint) return { ok: false, code: 'agent_tasks.no_checkpoint', message: '这个任务没有可接着做的现场' };
    const q = store.transition({ actor, taskId, to: 'queued' });
    if (!q.ok) return q;
    const job = enqueue(actor, taskId, { trigger: 'answer', resume: cp.checkpoint });
    return { ok: true, task: q.task, job, resumed: true };
  };

  return {
    // R3（2026-12-13 DSH）：开关判定必须带 actor——账号灰度白名单下不带身份一律算关（Codex 交接单问题 3）。
    enabled: (actor = null) => agentTasksEnabled(env, actor),
    create({ actor, conversationId = 'main', name, kind = 'generic', brief, originTurnId = null,
      userTaskId = null, linkedTaskId = null, workTaskId = null, projectId = null, workLinkBasis = null } = {}) {
      if (!agentTasksEnabled(env, actor)) return { ok: false, code: 'agent_tasks.disabled', message: '后台任务功能没开' };
      sweep(actor);
      // P1-D：显式任务/项目关联透传落盘（未提供时不写字段；校验/裁剪在 store.create）。
      const created = store.create({ actor, conversationId, name, kind, brief, originTurnId,
        userTaskId, linkedTaskId, workTaskId, projectId, workLinkBasis });
      if (!created.ok) return created;
      const job = enqueue(actor, created.task.taskId);
      return { ok: true, task: created.task, job };
    },
    list({ actor, limit = 10 } = {}) {
      sweep(actor);
      const r = store.list({ actor, limit: MAX_TASKS_PER_ACTOR });
      // R4：未结束任务优先，再补最近已结束（store 已按时间截断过 50 条，这里只重排/裁剪）。
      return r.ok ? { ...r, items: prioritizeAgentTasks(r.items, limit) } : r;
    },
    // 只读列表（AG-03，2026-12-09）：读路径不写——不跑断点降级 sweep，因而不会改 agent-tasks.json、
    // 也不会给用户发「任务中断」消息。影子/导出/主控上下文这类「读输入」必须走这里；
    // 交互列表（页面 GET / 主控工具 / 派活前）仍走 list，保留既有中断补投。
    listReadOnly({ actor, limit = 10 } = {}) {
      const r = store.list({ actor, limit: MAX_TASKS_PER_ACTOR });
      return r.ok ? { ...r, items: prioritizeAgentTasks(r.items, limit) } : r;
    },
    get({ actor, taskId } = {}) { return store.get({ actor, taskId }); },
    // 补充要求；任务在等他回答时，这就是他的回答 → 记下并接着做
    message({ actor, taskId, name, text } = {}) {
      const found = resolve(actor, { taskId, name });
      if (!found.ok) return found;
      // 开关关了就先拒（不留一条接不上的回答；交叉验证抓到）
      if (WAITING_STATUSES.includes(found.task.status) && !agentTasksEnabled(env, actor)) return { ok: false, code: 'agent_tasks.disabled', message: '后台任务功能没开' };
      const added = store.appendInput({ actor, taskId: found.task.taskId, text });
      if (!added.ok) return added;
      // 以追加后的最新状态判（resolve 读的是快照：期间任务刚停下来问他，这条就是回答）
      if (!WAITING_STATUSES.includes(added.task.status)) return added;
      const resumed = resumeTask(actor, found.task.taskId);
      // 两条回答并发：后一条接不上（已在排队）也算交上了——输入已记下，接着做时一起读到
      if (!resumed.ok && resumed.code === 'agent_tasks.bad_transition') return { ...added, resumed: true };
      return resumed.ok ? { ok: true, task: resumed.task, resumed: true, job: resumed.job } : resumed;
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
// 只读（AG-03，2026-12-09）：走 listReadOnly，不触发断点降级 sweep——读输入不得写 agent-tasks.json / 发中断消息。
export function agentTaskContextText(actor, { service = agentTaskService(), nowMs = Date.now() } = {}) {
  if (!service.enabled(actor)) return '';
  const list = typeof service.listReadOnly === 'function'
    ? service.listReadOnly({ actor, limit: 10 })
    : service.list({ actor, limit: 10 });
  if (!list.ok) return '';
  const recent = list.items.filter((t) => ACTIVE_STATUSES.includes(t.status) || nowMs - Date.parse(t.finishedAt || t.updatedAt) < 24 * 3600 * 1000).slice(0, 5);
  if (!recent.length) return '';
  const label = AGENT_TASK_STATUS_LABEL;
  const waiting = recent.some((t) => t.status === 'pending_user_answer');
  return '【后台任务】（你派出去的，结果会自动发到派活的对话里）\n' + recent.map((t) => '- 「' + t.name + '」' + label[t.status] +
    (t.status === 'pending_user_answer' && t.question ? '：问他「' + t.question.text.slice(0, 80) + '」' : '') +
    (t.status === 'succeeded' && t.result ? '：' + t.result.summary.slice(0, 80) : t.status === 'failed' && t.error ? '：' + t.error.message.slice(0, 60) : '')).join('\n') +
    (recent.some((t) => ACTIVE_STATUSES.includes(t.status) || t.status === 'pending_user_answer') ? '' : '\n现在没有在跑的后台任务。对话里早先说过「派出去了 / 还在查」、但上面列表里没有的，就是没派成——别再说在查；他要查就现在调 agent_task_create 派。') + // 12-09 交叉验证：历史里的假「派出去了」会被模型当真
    (waiting ? '\n他这句如果是在回答上面「等你回答」的问题，就调 agent_task_message（name 填那个任务名，text 填他的回答原话），然后告诉他「收到，接着做了」。' : '');
}
