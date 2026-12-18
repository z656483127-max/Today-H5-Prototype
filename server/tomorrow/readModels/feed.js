import { storeForOwner } from '../authn/ownerStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { createSuppressionStore } from '../suppression.js';
import { createSceneStore } from '../sceneContext.js';
import { readUnifiedCalendarEntries } from '../../store/calendarEntries.js';
import { candidatePipelineEnabled, readRoutedTasks } from '../candidatePipeline.js';
import { readDayState } from '../events/state.js';
import { buildDecideContext, parseStateHeader, decideFeed, summarizeFeed } from '../judge/decide.js';
import { finalizeFeed } from '../judge/feedPolicy.js';
import { dayStateToJudge } from '../judge/dayStateInput.js';
import { feedbackSignalsOf, feedbackAttributionFor, feedbackPushOf } from '../judge/feedbackSignals.js';
import { topicKey, topicTextOfTask } from '../feedbackShadow.js';
import { savedResultFacts } from '../evidenceChain.js';
import { createRelationStore } from '../relationGraph.js';
import { feedRelationAdvice } from '../application/relationCost.js';
import { collectInfoCandidates, judgeInfoCandidates } from './infoCandidates.js';
import { readImportanceLedger } from '../../store/deliveryJournal.js';
import { importanceLedgerEnabled } from '../pipelineFlags.js';
import { selectionLists } from '../contracts/pipelineStates.js';

// 今日浏览视图（view=today）：用户主动打开今日页时看的是「今天的事」，不是「此刻该给」。
// 判断照算且结果完整保留（items[].decision 仍是真实判定）——本视图只放宽列表过滤条件：
//   今天相关 = 判定 give_now/give_brief ｜ createdAt 在今天 ｜ dueAt 在今天。
// 明确不该展示的仍然排除：禁提（suppressed）与已完成（disposition=done）；muted 在 decideTask 已返回 null。
// 默认（无 view）维持既有推送语义与条目集合不变。
const DAY_FORMATTERS = new Map();
function browsingDayFormatter(timeZone) {
  const zone = typeof timeZone === 'string' && timeZone ? timeZone : 'Asia/Shanghai';
  if (!DAY_FORMATTERS.has(zone)) {
    try {
      DAY_FORMATTERS.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }));
    } catch {
      DAY_FORMATTERS.set(zone, null);
    }
  }
  return DAY_FORMATTERS.get(zone);
}
function localDayKeyOf(value, formatter) {
  if (!formatter || value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) return null;
  try { return formatter.format(new Date(ms)); } catch { return null; }
}
function todayKeyOf(nowMs, formatter) {
  if (!formatter || !Number.isFinite(nowMs)) return null;
  try { return formatter.format(new Date(nowMs)); } catch { return null; }
}
function todayBrowsingVisible(item, task, todayKey, formatter) {
  if (!item || item.suppressed === true) return false;
  if (item.disposition === 'done') return false;
  if (item.decision === 'give_now' || item.decision === 'give_brief') return true;
  if (!todayKey) return false;
  return localDayKeyOf(task?.createdAt, formatter) === todayKey
    || localDayKeyOf(task?.dueAt, formatter) === todayKey
    || localDayKeyOf(item.judgment?.order?.dueAt, formatter) === todayKey;
}

export function readFeedInputs(actor, stateHeader, {history = false, view, now, timeZone} = {}) {
  let suppressionRules;
  try {
    suppressionRules = createSuppressionStore().list(actor, { includeRevoked: false }).rules;
  } catch {
    return { ok: false, body: { ok: false, object: 'error', code: 'suppression.storage_error', message: '无法读取屏蔽规则，请稍后重试' } };
  }
  let scene = null;
  try { scene = createSceneStore().get(actor).scene; } catch {}
  const explicitState = parseStateHeader(stateHeader);
  const taskStore = storeForOwner(actor);
  const routedMode = candidatePipelineEnabled();
  const browsing = view === 'today';
  const unlimited = history || browsing;
  const routed = routedMode ? readRoutedTasks({ actor, taskStore, now: Date.now(), limit: unlimited ? Number.MAX_SAFE_INTEGER : 50 }) : null;
  if (routed && !routed.ok) return { ok: false, body: { ok: false, object: 'error', code: routed.code, message: routed.message } };
  const fbSnapshot = defaultFeedbackStore().fresh();
  if (fbSnapshot?.error) return { ok: false, body: { ok: false, object: 'error', code: 'feedback.storage_error', message: '无法读取反馈与任务状态，请稍后重试' } };
  const all = routedMode ? routed.tasks : taskStore.tasks.list({ limit: unlimited ? -1 : 50 });
  /* 今日浏览视图（用户主动看今日页）：plan 任务即纳入，不要求 result.title——
     否则 chat 刚建的 queued 任务（无执行结果）会被整体过滤，用户建了任务却看不到。
     默认（推送语义）保持原样：只处理有 result 的 plan 任务。 */
  const tasks = browsing
    ? all.filter(t => t.taskType === 'plan')
    : all.filter(t => t.taskType === 'plan' && t.result && t.result.title);
  // P0-2 候选面扩容：记忆/关系/日历/情绪也进「该不该给」判断（与任务同一 judge4 参数链）。
  // 采集只读且逐源降级；判断在 readJudgedFeed 里用同一份 decide 上下文完成。
  const infoNow = Number.isFinite(now) ? now : Date.now();
  const info = collectInfoCandidates({ actor, now: infoNow });
  // G3 ②：重要度延迟账只读叠加（开关默认关；读失败按无账本，不阻塞 feed）。
  let importanceLedger = null;
  if (importanceLedgerEnabled()) {
    try { importanceLedger = readImportanceLedger({ actor, itemIds: tasks.map(t => t.id) }); } catch { importanceLedger = null; }
  }
  return { ok: true, actor, scene, all, tasks, fbSnapshot, suppressionRules, explicitState, routedMode,
    infoCandidates: info.ok ? info.candidates : [], infoCandidatesOk: info.ok,
    ...(importanceLedger ? { importanceLedger } : {}),
    ...(history ? {history:true} : {}), ...(browsing ? {view:'today'} : {}),
    ...(Number.isFinite(now) ? {now} : {}), ...(typeof timeZone === 'string' && timeZone ? {timeZone} : {}) };
}

// Read day state, preferences and calendar once per request, after mandatory notification checks.
export function readJudgedFeed(input, brakeReviews) {
  const { actor, all, tasks, fbSnapshot, scene, suppressionRules, explicitState, view, now, timeZone } = input;
  let dayStateApplied = {};
  try {
    const ds = readDayState({ actor, fields: ['relationRecent', 'mood', 'bodyState', 'interrupted'] });
    if (ds?.ok) dayStateApplied = dayStateToJudge({ dayStateValues: ds.values, existing: explicitState });
  } catch {}
  // task-125：dayLoad 的统一日程输入与 /api/tomorrow/calendar、建议、推送判断同源（SQLite 正式日程 + 旧 calendar.json 兼容条目）。
  const calendarNow = Number.isFinite(now) ? now : Date.now();
  let calendarEntries = [];
  try { calendarEntries = readUnifiedCalendarEntries(actor, { now: calendarNow }) || []; } catch { calendarEntries = []; }
  const ctx = buildDecideContext({ actor, tasks: all, prefs: storeForOwner(actor).explicitPrefs.listByOwner(actor),
    fbSnapshot, suppressionRules, scene, header: explicitState, stateHints: dayStateApplied, brakeReviews,
    ...(Number.isFinite(now) ? {now} : {}),
    calendarEntries });
  ctx.importanceLedger = input.importanceLedger || null;
  const grouped = createRelationStore().grouped(actor);
  if (!grouped.ok) throw new Error('无法读取关系证据，请稍后重试');
  const edges = Object.values(grouped.groups || {}).flat();
  ctx.relationAdvice = new Map(tasks.map(task => [task.id, feedRelationAdvice({
    text: [task.name, task.result?.title, task.description].filter(Boolean).join(' '), scene, edges,
  })]));
  const ranked = decideFeed(tasks, ctx);
  // P0-2：非任务候选用同一份判定上下文跑 judge4 参数链（不混入 items/recipe——卡片契约不变）。
  const infoJudged = judgeInfoCandidates({ candidates: input.infoCandidates || [], ctx });
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const items = ranked.items.map(decision => {
    const task = taskById.get(decision.id);
    return { ...decision, title: task.name, source: String(task.description || ''), brief: savedResultFacts(task),
      ...(input.history ? {taskVersion:task.version??task.updatedAt??task.createdAt??null,createdAt:task.createdAt} : {}),
      feedbackItems: fbSnapshot.listFeedback({ actor, taskId: task.id }) };
  });
  const feedbackActions = feedbackActionsOf(input);
  const finalized = finalizeFeed(items, ranked.state, feedbackActions.downgradeIds, feedbackActions.skipIds);
  // G3 ②：finalize 会重算 judgment（只含 counts/silent），这里补回三张反向 id 清单（不删证据）。
  const withSelection = ctx.importanceLedgerOn
    ? { ...finalized, judgment: { ...finalized.judgment, selection: selectionLists(finalized.items) } }
    : finalized;
  const base = {
    ...withSelection,
    ...(infoJudged.items.length ? { infoCandidates: infoJudged.items, infoCandidateCounts: infoJudged.counts, infoCandidateBySource: infoJudged.bySource } : {}),
    suppressions: { active: suppressionRules.length, matched: items.filter(item => item.suppressed).length, storeOk: true },
    dayStateApplied: Object.fromEntries(Object.entries(dayStateApplied).filter(([key]) => !(key in explicitState))),
  };
  if (view !== 'today') return base;
  // 今日浏览视图：判定结果照抄、只放宽列表过滤（今天的全部任务，含 defer/drop），
  // 计数按返回集合重新汇总，保证 judgment.counts 与 items 一致。
  const formatter = browsingDayFormatter(timeZone);
  const todayKey = todayKeyOf(Number.isFinite(now) ? now : Date.now(), formatter);
  const kept = base.items.filter(item => todayBrowsingVisible(item, taskById.get(item.id), todayKey, formatter));
  return { ...base, items: kept, judgment: { ...base.judgment, ...summarizeFeed(kept) } };
}

// 反馈 → 判断动作（P0-5：12 类原因码接进判断层）。
//   老口径（无原因码、kind 驱动）：同主题 not_interested → 降一档（downgradeIds）。
//   新口径（带 12 类原因码）：按归因——内容/相关性 → 不推（skipIds）；选量偏多/表述/紧急程度 → 降一档；
//   嫌少/产品问题类 → 不改内容判断（shouldDowngrade/feedbackPushOf 已按同一归因表判定）。
function feedbackActionsOf({ actor, fbSnapshot, tasks }) {
  const signals = feedbackSignalsOf({ feedbacks: fbSnapshot.listFeedback({ actor }) });
  const now = Date.now();
  const downgradeIds = new Set();
  const skipIds = new Map();
  for (const task of tasks) {
    const key = topicKey(topicTextOfTask(task));
    const signal = key ? signals[key] : null;
    if (!signal) continue;
    const push = feedbackPushOf({ signal, now });
    if (push === 'skip') { skipIds.set(task.id, feedbackAttributionFor(signal)); continue; }
    if (push === 'brief') downgradeIds.add(task.id);
  }
  return { downgradeIds, skipIds };
}
