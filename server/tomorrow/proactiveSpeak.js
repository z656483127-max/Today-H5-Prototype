import { relationCostOf } from './application/relationCost.js';
import { evaluateCondition } from './conditionEngine.js';
import { insightNoiseOf, isImportantDiscoveryFact, cleanInsightPunctuation } from './insightQuality.js';
// proactiveSpeak.js — A2 主动涌现式呈现（M3/O10）的评估层（纯判断：不写盘、不派发、不 bump 配额）。
//
// 依据（冻结反例 ds-post-proactive.test.mjs 文件头契约）：
//   无需用户提问，系统在条件满足时主动发起（到点提醒 / 重要发现主动说 / 状态变化提议），
//   走「定时 → 判断 → 推送/开口」链路；本文件只做「判断」，何时 tick、投递与否由调用方负责。
//
// 三种触发（一律按入参 now 判定，不读墙钟）：
//   TRIGGER_DUE     本 actor 任务行 dueAt 为有限数字 epoch ms：
//                     now ∈ [dueAt - 60min, dueAt)  → kind:'proposal'（提前提议：要不要现在安排）
//                     now ∈ [dueAt, dueAt + 60min]  → kind:'reminder'（到点提醒）
//   TRIGGER_MEMORY  本 actor 记忆事实 decay === null（不衰减=重要）、type !== 'taboo'、
//                     createdAt ∈ [now - 24h, now] → kind:'nudge'（fact 带 taskId 则 item 带 taskId）
//   TRIGGER_STUCK   本 actor 任务行 status === 'stuck' → kind:'nudge'（带 taskId）
//
// O14 克制（不该说就不说）：
//   · 屏蔽链：读本 actor 生效中的 suppression 规则（createSuppressionStore，路径与既有 suppressionStatePath 一致），
//     对每个候选按 checkSuppression（taskId/theme 命中）拦截 → suppressed:true、reasonCode:'suppressed'；
//     规则撤回（revoke）后恢复可投递。被抑制条目仍留在 items 中（可查可改，不静默丢）。
//   · 日上限防轰炸：quota.used = 当日 day_state deliveredToday.count（events/state.readDayState +
//     events/identity.localDayKey(now)；行缺失按 0，读失败 fail-closed）；used >= PROACTIVE_DAILY_CAP →
//     该次评估全部候选 suppressed:true、reasonCode:'quota_exceeded'。本模块不 bump 计数（计数由投递方负责）。
//
// 返回（成功）：{ ok:true, items:[{ id, kind, text, taskId?, suppressed, reasonCode? }],
//                quota:{ used, cap: PROACTIVE_DAILY_CAP } }；无任何触发 → items:[]（不编造）。
// 失败（fail-closed，显式、不抛异常）：{ ok:false, code, message }，code ∈
//   proactive.invalid_actor / proactive.invalid_input / proactive.storage_error。
// 顺序：TRIGGER_DUE（dueAt 升序）→ TRIGGER_MEMORY（createdAt 升序，同刻按 factId）→ TRIGGER_STUCK（taskId 升序）。
import { readMemoryState } from './memory/backend.js';
import { checkSuppression, createSuppressionStore } from './suppression.js';
import { storeForOwner } from './authn/ownerStore.js';
import { readDayState } from './events/state.js';
import { localDayKey } from './events/identity.js';

export const PROACTIVE_DAILY_CAP = 5;
export const PROACTIVE_KINDS = Object.freeze(['reminder', 'proposal', 'nudge']);

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// TRIGGER_DUE：提前 60 分钟进入 proposal 窗口；到点后 60 分钟内仍 reminder。
const DUE_AHEAD_MS = HOUR;
const DUE_TRAIL_MS = HOUR;
// TRIGGER_MEMORY：24 小时内的新落记忆才算「新发现」。
const FRESH_MS = DAY;
// 任务读取不得因分页截断漏掉窗口内任务（store 层 list 默认分页很小）。
const TASK_SCAN_LIMIT = 100000;

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (actor) => typeof actor === 'string' && !!actor.trim();
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// 记忆域没有「按 actor 全量列举」的公开 API；本模块按当前存储模式只读解析（json / dual 读 memory.json，
// sqlite 读 tomorrow.sqlite）。读失败必须 fail-closed（不得按空集继续装作「没话可说」）。
function readActorFacts(actor) {
  const state = readMemoryState();
  if (state?.version !== 1 || !Array.isArray(state.facts)) throw new Error('invalid memory store');
  return state.facts.filter((fact) => {
    if (!fact || typeof fact.factId !== 'string' || !fact.factId.trim() ||
      typeof fact.actor !== 'string' || !fact.actor.trim()) {
      throw new Error('invalid memory store');
    }
    return fact.actor === actor;
  });
}

function readTasks(actor) {
  const rows = storeForOwner(actor).tasks.list({ limit: TASK_SCAN_LIMIT });
  if (!Array.isArray(rows)) throw new Error('invalid task store');
  return rows;
}

function readActiveRules(actor) {
  return createSuppressionStore().list(actor).rules;
}

function readQuotaUsed(actor, now) {
  const daily = readDayState({ actor, dayKey: localDayKey(now), fields: ['deliveredToday'] });
  if (!daily || daily.ok !== true) throw new Error('day state unavailable');
  if (!Object.hasOwn(daily.values || {}, 'deliveredToday')) return 0;
  const count = daily.values.deliveredToday?.count;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('invalid deliveredToday count');
  return count;
}

const clockText = (ms) => {
  const date = new Date(ms);
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
};

const taskLabel = (task) => {
  const name = typeof task.name === 'string' && task.name.trim() ? '「' + task.name.trim() + '」' : '';
  return '任务 ' + task.id + name;
};

// ---------- TRIGGER_DUE：到期任务（proposal / reminder）----------
function dueCandidates(tasks, now) {
  const rows = [];
  for (const task of tasks) {
    if (!task || typeof task !== 'object' || typeof task.id !== 'string' || !task.id.trim()) continue;
    if (task.dueAt === null || task.dueAt === undefined) continue;
    const dueAt = Number(task.dueAt);
    if (!Number.isFinite(dueAt)) continue;
    if (evaluateCondition({ actor: 'scheduler', condition: 'proactive.ahead', ctx: { dueAt }, now }).satisfied) {
      rows.push({ kind: 'proposal', taskId: task.id, ref: task.id, dueAt, task });
    } else if (evaluateCondition({ actor: 'scheduler', condition: 'proactive.due', ctx: { dueAt }, now }).satisfied) {
      rows.push({ kind: 'reminder', taskId: task.id, ref: task.id, dueAt, task });
    }
  }
  rows.sort((a, b) => a.dueAt - b.dueAt || compareText(a.taskId, b.taskId) || compareText(a.kind, b.kind));
  return rows;
}

// ---------- TRIGGER_MEMORY：重要记忆新落（nudge）----------
function memoryCandidates(facts, now) {
  const rows = [];
  for (const fact of facts) {
    // 禁忌（type='taboo'）永不主动说出口。
    if ((fact.type || 'fact') === 'taboo') continue;
    // 只有「不衰减=重要」的记忆才算重要发现；弱记忆（decay 有限数字）不主动说。
    if (fact.decay !== null) continue;
    // A5/G2-G4：系统结果（「我替你办成了…」/生成文件）、测试/验收/元事实、问句/寒暄不是重要发现，
    // 不进「我注意到」（A2 分型合并后 kind=system_outcome|meta_test 也会在此被排除；读口另有过滤）。
    if (insightNoiseOf(fact.text) !== null) continue;
    // R7.1/D9：重要发现只推计划/承诺/重要事项；简单偏好（喜欢喝热美式）与静态身份事实不当「重要发现」。
    if (!isImportantDiscoveryFact(fact)) continue;
    const createdAt = typeof fact.createdAt === 'string' ? Date.parse(fact.createdAt) : NaN;
    if (!Number.isFinite(createdAt)) continue;
    if (createdAt < now - FRESH_MS || createdAt > now) continue;
    const taskId = typeof fact.taskId === 'string' && fact.taskId.trim() ? fact.taskId : undefined;
    rows.push({ kind: 'nudge', ref: fact.factId, createdAt, fact, taskId, theme: fact.theme || null });
  }
  rows.sort((a, b) => a.createdAt - b.createdAt || compareText(a.fact.factId, b.fact.factId));
  return rows;
}

// ---------- TRIGGER_STUCK：状态卡住（nudge）----------
function stuckCandidates(tasks) {
  return tasks
    .filter((task) => task && typeof task === 'object' && task.status === 'stuck' &&
      typeof task.id === 'string' && !!task.id.trim())
    .map((task) => ({ kind: 'nudge', taskId: task.id, ref: task.id, task }))
    .sort((a, b) => compareText(a.taskId, b.taskId));
}

function textOf(candidate, now) {
  if (candidate.kind === 'proposal') {
    const minutes = Math.max(0, Math.round((candidate.dueAt - now) / MINUTE));
    return taskLabel(candidate.task) + ' 将在 ' + clockText(candidate.dueAt) + ' 到点，要不要现在先安排？（还有约 ' + minutes + ' 分钟）';
  }
  if (candidate.kind === 'reminder') {
    return '到点提醒：' + taskLabel(candidate.task) + ' 的预定时间 ' + clockText(candidate.dueAt) + ' 已到，请确认是否开始。';
  }
  if (candidate.fact) {
    const text = typeof candidate.fact.text === 'string' ? candidate.fact.text.trim() : '';
    // R7.1/D9：去掉句末叠标点（「…。，要不要」→「…。要不要」）；截断时不留半截标点。
    const cleaned = cleanInsightPunctuation(text).replace(/[。！？!?；;：:，,、\s]+$/u, '');
    const snippet = cleaned.length > 40 ? cleaned.slice(0, 40).replace(/[，,、；;：:\s]+$/u, '') + '…' : cleaned;
    return '你刚记下一条重要发现（' + candidate.fact.factId + '）：' + (snippet || '（无正文）') + '。要不要展开看看？';
  }
  return taskLabel(candidate.task) + ' 卡住了，需要你决定下一步：继续、调整还是先放着？';
}

export function evaluateProactive(input = {}) {
  const { actor, now } = input || {};
  // 校验顺序：actor → now → 读域 → 判断（非法 now 不得到读域后才报错）。
  if (!validActor(actor)) return fail('proactive.invalid_actor', '需要有效账号');
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) {
    return fail('proactive.invalid_input', 'now 必须是有效毫秒时间戳');
  }
  try {
    const tasks = readTasks(actor);
    const facts = readActorFacts(actor);
    const rules = readActiveRules(actor);
    const used = readQuotaUsed(actor, now);
    const overCap = used >= PROACTIVE_DAILY_CAP;

    const candidates = [
      ...dueCandidates(tasks, now),
      ...memoryCandidates(facts, now),
      ...stuckCandidates(tasks),
    ];

    const items = candidates.map((candidate) => {
      const item = {
        id: 'proactive|' + candidate.kind + '|' + candidate.ref + '|' + now,
        kind: candidate.kind,
        text: textOf(candidate, now),
        suppressed: false,
      };
      if (candidate.taskId) {
        item.taskId = candidate.taskId;
        const cost = relationCostOf({text:[candidate.task?.name,candidate.task?.description].filter(Boolean).join(' ')});
        if (cost.category !== 'unknown') item.relationCost = cost;
      }
      // 日上限优先：超限时该次评估全部候选显式 quota_exceeded（不再产出可投递项，也不静默丢）。
      if (overCap) {
        item.suppressed = true;
        item.reasonCode = 'quota_exceeded';
        return item;
      }
      const target = { taskId: candidate.taskId || null, theme: candidate.theme || null };
      const hit = checkSuppression(rules, target, { now });
      if (hit.blocked) {
        item.suppressed = true;
        item.reasonCode = 'suppressed';
      }
      return item;
    });

    return { ok: true, items, quota: { used, cap: PROACTIVE_DAILY_CAP } };
  } catch (error) {
    return fail('proactive.storage_error', '主动涌现评估读取失败：' + String((error && error.message) || error));
  }
}
