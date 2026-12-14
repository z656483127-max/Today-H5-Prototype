// C 线 · 底座第三期：主控拆计划 + 子任务的接线（DSH 2026-12-10）【L4 应用层】
// 任务卡 C1-C5：复杂请求（≥2 个不同动作）先出 ≤5 步计划 → 严格顺序逐 step 走统一入口 invoke（runId=turnId，
// 自动进运行账）→ 每步过检查（真做了/有依据），读操作不合格重试 1 次、写操作不重复写、仍不成就如实说明 →
// 回复里列出计划与每步状态，可回「停」/「继续」。
// 接线只有一处：application/chat.js 的 beginChat 返回的 run() 里调用 runPlannedTurn(...)；
// 开关 TOMORROW_PLAN_V1 默认关——关/简单请求时本模块立刻返回 false，聊天主链逐字不变。
import { invoke } from '../runtime/registry.js';
import { defaultCatalogOnce, runChatTool } from '../runtime/catalog.js';
import { createCapUsage } from '../runtime/capUsage.js';
import { createRunLedger, traceEmit } from '../runtime/runLedger.js';
import { duePlan } from '../dueTime.js';
import { isOpenTask, sortOpenTasks } from '../taskOpen.js';
import { projectTask } from '../taskProjection.js';
import { autoCompleteSpoken } from './cardTaskSync.js';
import { rememberExplicit } from './explicitMemory.js';
import { planV1Enabled, isStopCommand, isContinueCommand, detectIntents } from '../runtime/plan/detect.js';
import { buildPlan } from '../runtime/plan/planner.js';
import { executePlan } from '../runtime/plan/execute.js';
import { formatPlanReceipt, summarizeResults } from '../runtime/plan/receipt.js';
import { registerPlanCapabilities } from '../runtime/plan/capabilities.js';
import { createPlanStore } from '../runtime/plan/store.js';
import { storeForOwner } from './persistence.js';

const PLAN_BUDGET_MS = 120000; // 一轮计划的总时长上限（到点停，不无限拖着一轮对话）
const TASK_LIST_LIMIT = 8;
const DUE_FMT = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

function clip(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

// 计划回复是规则回复：turn.started/turn.completed 的 model 只做展示，不调模型、不产生计费派发。
// 不 import ports/model（L1）：L4→L1 会新增跨级边；这里只带前端需要的字段，requestMode 固定 rule。
function ruleModel(env = process.env) {
  return {
    provider: 'deepseek',
    model: String(env.DEEPSEEK_MODEL || env.DEEPSEEK_CHAT_MODEL || ''),
    providerConfigured: false,
    providerEnabled: false,
    gateOpen: false,
    requestMode: 'rule',
    lastRequestMode: 'rule',
  };
}

function dueIsoOf(text) {
  try {
    const plan = duePlan('', String(text || ''));
    return plan && Number.isFinite(plan.dueAt) ? new Date(plan.dueAt).toISOString() : null;
  } catch { return null; }
}

function dueLabel(ms) {
  try { return DUE_FMT.format(new Date(Number(ms))); } catch { return ''; }
}

/** 「列任务清单」的内部能力执行器：只读本人未完成任务（任务页同一口径 isOpenTask/sortOpenTasks）。 */
export function planTaskListEvidence(actor) {
  try {
    const rows = (storeForOwner(actor).tasks.list({ limit: 50 }) || []).map(projectTask).filter(Boolean);
    const open = sortOpenTasks(rows.filter(isOpenTask));
    if (!open.length) return { ok: true, noop: true, text: '任务清单里没有未完成的事。', data: { total: 0, tasks: [] } };
    const shown = open.slice(0, TASK_LIST_LIMIT).map((task, i) => {
      const title = String(task.title || task.name || '未命名');
      const due = Number.isFinite(Number(task.dueAt)) && task.dueAt ? '（' + dueLabel(task.dueAt) + '）' : '';
      return (i + 1) + '. ' + title + due;
    });
    return {
      ok: true,
      text: '未完成任务 ' + open.length + ' 件：\n' + shown.join('\n'),
      data: { total: open.length, tasks: open.slice(0, TASK_LIST_LIMIT).map((t) => ({ id: t.id || null, title: t.title || t.name || null, dueAt: Number.isFinite(Number(t.dueAt)) ? Number(t.dueAt) : null })) },
    };
  } catch (error) {
    return { ok: false, code: 'plan.task_list_failed', message: '任务清单读不出来：' + clip(error && error.message || error, 100) };
  }
}

function buildRunners(plan, toolContext, actor) {
  const runners = {};
  for (const step of (plan && plan.steps) || []) {
    const name = step && step.capability;
    if (!name || runners[name]) continue;
    runners[name] = name === 'plan_task_list'
      ? () => planTaskListEvidence(actor)
      : (args) => runChatTool(name, args, toolContext || undefined);
  }
  return runners;
}

/** 计划 JSON（给前端只读展示/管理台；不含参数原文，避免把他的内容二次外发）。 */
export function publicPlan(plan, resumed = false) {
  const steps = (plan && plan.steps) || [];
  return {
    planId: plan && plan.planId || null,
    version: plan && plan.version || 1,
    request: plan && plan.request || '',
    maxSteps: plan && plan.maxSteps || 5,
    remained: steps.length,
    resumed: resumed === true,
    hint: '执行中想停就回一句「停」',
    steps: steps.map((s) => ({ n: s.n, action: s.action, capability: s.capability, dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : [] })),
  };
}

async function preTurnEffects(turn, send) {
  const effects = { spokenDone: null, remembered: null };
  try { effects.spokenDone = await autoCompleteSpoken(turn.actor, turn.text); } catch { effects.spokenDone = null; }
  if (effects.spokenDone) send('task.completed', { turnId: turn.turnId, taskId: effects.spokenDone.taskId, name: effects.spokenDone.name, via: 'spoken' });
  try { effects.remembered = rememberExplicit(turn.actor, turn.text, { source: { conversationId: turn.conversationId, messageId: turn.user && turn.user.id, turnId: turn.turnId, sourceKind: 'explicit_remember' } }); } catch { effects.remembered = null; }
  if (effects.remembered) send('memory.updated', { turnId: turn.turnId, conversationId: turn.conversationId, via: 'explicit', items: [effects.remembered] });
  return effects;
}

async function executeForTurn({ turn, plan, toolContext, signal, send, env, priorResults = [] }) {
  const registry = registerPlanCapabilities(defaultCatalogOnce());
  const ledger = createRunLedger({ env });
  const usage = createCapUsage({ env });
  const runners = buildRunners(plan, toolContext, turn.actor);
  const runInvoke = (name, args, ctx = {}) => invoke(registry, name, args, {
    actor: turn.actor,
    surface: 'chat',
    signal: signal || undefined,
    env,
    usage,
    runId: turn.turnId, // C2：runId = 本轮 turnId，步骤自动进运行账
    step: ctx.step,
    emit: traceEmit({ actor: turn.actor, runId: turn.turnId, surface: 'chat', ledger, emit: send }),
    runners,
  });
  return executePlan({
    plan,
    invoke: runInvoke,
    signal,
    budgetMs: PLAN_BUDGET_MS,
    priorResults,
    isIdempotent: (name) => { const cap = registry.get(name); return !!(cap && cap.idempotent); },
    onStep: (result) => send('plan.step', {
      planId: plan.planId,
      turnId: turn.turnId,
      n: result.n,
      capability: result.capability,
      status: result.status,
      attempt: result.attempt,
      code: result.code || null,
      ms: result.ms || 0,
      preview: result.status === 'done' ? clip(result.evidence, 120) : clip(result.reason, 120),
    }),
  });
}

async function deliverReceipt({ turn, plan, results, receipt, model, send, store, status }) {
  send('message.delta', { delta: receipt });
  let assistant = null;
  try { assistant = turn.saveReply(receipt, 'rule'); } catch (error) { assistant = { ok: false, code: 'chat.save_failed', message: String(error && error.message || error) }; }
  if (!assistant || assistant.ok !== true || !assistant.item) {
    send('turn.failed', { ok: false, turnId: turn.turnId, code: (assistant && assistant.code) || 'chat.save_failed', message: '回复保存失败，请重试', retryable: true });
    return { handled: true, interrupted: false };
  }
  send('turn.completed', {
    turnId: turn.turnId,
    messageId: assistant.item.id,
    model,
    chars: receipt.length,
    tools: (results || []).filter((r) => r.status === 'done').map((r) => r.capability).filter(Boolean),
  });
  try { const emotion = turn.emotion && turn.emotion(); if (emotion && emotion.ok) send('emotion.updated', { turnId: turn.turnId, basis: emotion.basis, emotion: emotion.emotion }); } catch { /* 情绪线索失败不影响回执 */ }
  try { store.save({ actor: turn.actor, conversationId: turn.conversationId, planId: plan.planId, turnId: turn.turnId, status, plan, results }); } catch { /* 计划状态写失败不影响已发出的回复 */ }
  // 计划回复是规则回复（mode=rule）：与既有规则回复口径一致，不做自动记忆抽取（不额外写入未经确认的内容）。
  return { handled: true, interrupted: false };
}

async function runPlan({ turn, plan, send, store, toolContext, signal, env, resumed = false, priorResults = [] }) {
  const model = ruleModel(env);
  send('turn.started', { turnId: turn.turnId, model, memories: null, userMessageId: turn.user && turn.user.id });
  await preTurnEffects(turn, send);
  send('plan.created', { turnId: turn.turnId, resumed, plan: publicPlan(plan, resumed) });
  const results = await executeForTurn({ turn, plan, toolContext, signal, send, env, priorResults });
  if (signal && signal.aborted) {
    try { store.save({ actor: turn.actor, conversationId: turn.conversationId, planId: plan.planId, turnId: turn.turnId, status: 'paused', plan, results }); } catch { /* 断流不阻断取消回执 */ }
    send('turn.cancelled', { ok: false, turnId: turn.turnId, code: 'chat.cancelled', reason: 'client_aborted' });
    return { handled: true, interrupted: true };
  }
  const receipt = formatPlanReceipt({ plan, results, mode: 'completed' });
  send('plan.done', { planId: plan.planId, turnId: turn.turnId, ok: results.every((r) => r.status === 'done'), steps: summarizeResults(results) });
  return deliverReceipt({ turn, plan, results, receipt, model, send, store, status: 'completed' });
}

async function stopPausedPlan({ turn, last, send, store, env }) {
  const model = ruleModel(env);
  send('turn.started', { turnId: turn.turnId, model, memories: null, userMessageId: turn.user && turn.user.id });
  const prior = Array.isArray(last.results) ? last.results : [];
  const byNo = new Map(prior.map((r) => [r.n, r]));
  const results = (last.plan.steps || []).map((step) => byNo.get(step.n) || {
    n: step.n, capability: step.capability, status: 'stopped', attempt: 0, code: 'plan.stopped', reason: '按你说的停了，这一步没有开始',
  }).map((r) => (r.status === 'done' ? r : { ...r, status: 'stopped', reason: '按你说的停了' }));
  try { store.save({ actor: turn.actor, conversationId: turn.conversationId, planId: last.planId, turnId: turn.turnId, status: 'stopped', plan: last.plan, results }); } catch { /* 状态写失败也照样回执 */ }
  const receipt = formatPlanReceipt({ plan: last.plan, results, mode: 'stopped' });
  send('plan.stopped', { planId: last.planId, turnId: turn.turnId, plan: publicPlan(last.plan), steps: summarizeResults(results) });
  return deliverReceipt({ turn, plan: last.plan, results, receipt, model, send, store, status: 'stopped' });
}

async function continuePlan({ turn, last, send, store, toolContext, signal, env }) {
  const prior = (Array.isArray(last.results) ? last.results : []).filter((r) => r.status === 'done');
  return runPlan({ turn, plan: last.plan, send, store, toolContext, signal, env, resumed: true, priorResults: prior });
}

/**
 * 唯一接线点：beginChat 的 run() 里调用。
 * 返回 true = 这一轮已由计划处理（已发 turn.started/…/turn.completed 并落库）；false = 走原来的 runChat（行为不变）。
 */
export async function runPlannedTurn({ input = {}, turn, toolContext = null, emit = () => {}, env = process.env } = {}) {
  if (!planV1Enabled(env, (turn && turn.actor) || null)) return false;
  if (!turn || typeof turn !== 'object') return false;
  if (input && input.noTools === true) return false; // 他明确关了工具；计划里全是工具步骤，不越权
  if (turn.replay) return false; // 同轮重试：不重放已经做过的步骤（避免重复写）
  const text = String(turn.text || '').trim();
  if (!text) return false;
  const send = (event, data) => { try { emit(event, data); } catch { /* 断流不影响已经做完的步骤 */ } };
  const signal = (input && input.signal) || null;
  const store = createPlanStore({ env });
  let last = null;
  try { last = store.latest({ actor: turn.actor, conversationId: turn.conversationId }); } catch { last = null; }
  let outcome = null;
  try {
    if (isStopCommand(text) && last && last.status === 'paused' && last.plan) {
      outcome = await stopPausedPlan({ turn, last, send, store, env });
    } else if (isContinueCommand(text) && last && last.status === 'paused' && last.plan) {
      outcome = await continuePlan({ turn, last, send, store, toolContext, signal, env });
    } else {
      const intents = detectIntents(text);
      if (intents.length >= 2) {
        const plan = buildPlan({ text, intents, dueAt: dueIsoOf(text), turnId: turn.turnId });
        if (plan) outcome = await runPlan({ turn, plan, send, store, toolContext, signal, env });
      }
    }
  } catch (error) {
    send('turn.failed', { ok: false, turnId: turn.turnId, code: 'plan.failed', message: '计划这一步没跑成：' + clip(error && error.message || error, 160), retryable: false });
    outcome = { handled: true, interrupted: false };
  }
  if (!outcome || outcome.handled !== true) return false;
  try { turn.markInterrupted(outcome.interrupted === true); } catch { /* 标记失败不阻断收尾 */ }
  try { turn.release(); } catch { /* 放锁失败不阻断收尾 */ }
  return true;
}
