import { applyPrefsToDecision } from '../preferences.js';
import { shadowFor } from '../feedbackShadow.js';
import { applyFeedbackDecision } from '../feedbackDecision.js';
import { applyContext } from '../contextDecision.js';
import { dayOf, plannedForDay } from '../judge/briefDay.js';

export function readContrastDecision({ task, actor, prefs, fb, scene = 'work' }) {
  const dis = task.disposition || 'pending';
  const ts = fb.getTaskState({ taskId: task.id, actor }) || { state: 'pending' };
  const kinds = fb.feedbackKindsFor({ taskId: task.id, actor }) || [];
  const dismissed = kinds.includes('dismiss');
  const notInterested = kinds.includes('not_interested');
  let base;
  if (ts.state === 'muted') base = 'skip';
  else if (task.status !== 'succeeded') base = 'skip';
  else if (notInterested || dismissed) base = 'skip';
  else if (ts.state === 'deferred' || dis === 'deferred') base = 'later';
  else if (dis === 'done') base = 'give_brief';
  else base = 'give_now';
  const applied = applyPrefsToDecision(base, prefs);
  const shadow = shadowFor({ store: fb, actor, task });
  const adjusted = applyFeedbackDecision(applied.decision, shadow);
  const contextual = applyContext({ context: scene, decision: adjusted.decision, reason: '' });
  return {
    taskState: ts.state, dismissed, notInterested, decision: contextual.decision,
    preferenceReason: applied.reasonSuffix, feedbackApplied: adjusted.policy.applied,
  };
}

export function dailyTaskCounts(tasks, nowText, calendar) {
  const today = dayOf(nowText, calendar);
  const planned = [];
  let done = 0;
  let pending = 0;
  for (const task of Array.isArray(tasks) && today ? tasks : []) {
    if (!task) continue;
    const completed = task.disposition === 'done';
    const completedToday = completed && dayOf(task.completedAt, calendar) === today;
    if (completedToday) done++;
    if ((!completed || completedToday) && plannedForDay(task, today, calendar)) {
      planned.push(task);
      if (!completed) pending++;
    }
  }
  return { planned, done, pending };
}
