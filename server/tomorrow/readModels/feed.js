import { storeForOwner } from '../authn/ownerStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { createSuppressionStore } from '../suppression.js';
import { createSceneStore } from '../sceneContext.js';
import { createCalendarStore } from '../calendarStore.js';
import { candidatePipelineEnabled, readRoutedTasks } from '../candidatePipeline.js';
import { readDayState } from '../events/state.js';
import { buildDecideContext, parseStateHeader, decideFeed } from '../judge/decide.js';
import { finalizeFeed } from '../judge/feedPolicy.js';
import { dayStateToJudge } from '../judge/dayStateInput.js';
import { feedbackSignalsOf, shouldDowngrade } from '../judge/feedbackSignals.js';
import { topicKey, topicTextOfTask } from '../feedbackShadow.js';
import { savedResultFacts } from '../evidenceChain.js';
import { createRelationStore } from '../relationGraph.js';
import { feedRelationAdvice } from '../application/relationCost.js';

export function readFeedInputs(actor, stateHeader, {history = false} = {}) {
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
  const routed = routedMode ? readRoutedTasks({ actor, taskStore, now: Date.now(), limit: history ? Number.MAX_SAFE_INTEGER : 50 }) : null;
  if (routed && !routed.ok) return { ok: false, body: { ok: false, object: 'error', code: routed.code, message: routed.message } };
  const fbSnapshot = defaultFeedbackStore().fresh();
  if (fbSnapshot?.error) return { ok: false, body: { ok: false, object: 'error', code: 'feedback.storage_error', message: '无法读取反馈与任务状态，请稍后重试' } };
  const all = routedMode ? routed.tasks : taskStore.tasks.list({ limit: history ? -1 : 50 });
  const tasks = all.filter(t => t.taskType === 'plan' && t.result && t.result.title);
  return { ok: true, actor, scene, all, tasks, fbSnapshot, suppressionRules, explicitState, ...(history ? {history:true} : {}) };
}

// Read day state, preferences and calendar once per request, after mandatory notification checks.
export function readJudgedFeed(input, brakeReviews) {
  const { actor, all, tasks, fbSnapshot, scene, suppressionRules, explicitState } = input;
  let dayStateApplied = {};
  try {
    const ds = readDayState({ actor, fields: ['relationRecent', 'mood', 'bodyState', 'interrupted'] });
    if (ds?.ok) dayStateApplied = dayStateToJudge({ dayStateValues: ds.values, existing: explicitState });
  } catch {}
  const ctx = buildDecideContext({ actor, tasks: all, prefs: storeForOwner(actor).explicitPrefs.listByOwner(actor),
    fbSnapshot, suppressionRules, scene, header: explicitState, stateHints: dayStateApplied, brakeReviews,
    calendarEntries: createCalendarStore().list({ actor }) });
  const grouped = createRelationStore().grouped(actor);
  if (!grouped.ok) throw new Error('无法读取关系证据，请稍后重试');
  const edges = Object.values(grouped.groups || {}).flat();
  ctx.relationAdvice = new Map(tasks.map(task => [task.id, feedRelationAdvice({
    text: [task.name, task.result?.title, task.description].filter(Boolean).join(' '), scene, edges,
  })]));
  const ranked = decideFeed(tasks, ctx);
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const items = ranked.items.map(decision => {
    const task = taskById.get(decision.id);
    return { ...decision, title: task.name, source: String(task.description || ''), brief: savedResultFacts(task),
      ...(input.history ? {taskVersion:task.version??task.updatedAt??task.createdAt??null,createdAt:task.createdAt} : {}),
      feedbackItems: fbSnapshot.listFeedback({ actor, taskId: task.id }) };
  });
  return {
    ...finalizeFeed(items, ranked.state, feedbackDowngradeIds(input)),
    suppressions: { active: suppressionRules.length, matched: items.filter(item => item.suppressed).length, storeOk: true },
    dayStateApplied: Object.fromEntries(Object.entries(dayStateApplied).filter(([key]) => !(key in explicitState))),
  };
}

function feedbackDowngradeIds({ actor, fbSnapshot, tasks }) {
  const signals = feedbackSignalsOf({ feedbacks: fbSnapshot.listFeedback({ actor }) });
  const now = Date.now();
  const ids = new Set();
  for (const task of tasks) {
    const key = topicKey(topicTextOfTask(task));
    if (key && signals[key] && shouldDowngrade({ signal: signals[key], now })) ids.add(task.id);
  }
  return ids;
}
