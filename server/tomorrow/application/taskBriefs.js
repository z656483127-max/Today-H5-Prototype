import { readContrastDecision, dailyTaskCounts } from '../readModels/briefInputs.js';
import { presentContrastRow } from '../presentation/contrastRow.js';
import { morningOf, eveningOf, healthOf, briefDayFormatter } from '../presentation/dailyBriefs.js';
import { savedResultFacts } from '../evidenceChain.js';
import { presentBrief } from '../presentation/brief.js';

export function briefOf(task) {
  return presentBrief(savedResultFacts(task));
}

export function tomorrowRowOf({ task, actor, prefs, fb, scene = 'work' }) {
  const decisionInputs = readContrastDecision({ task, actor, prefs, fb, scene });
  const row = presentContrastRow({ task, prefs, scene, decisionInputs });
  return { ...row, brief: briefOf(task) };
}

export function composeBriefs({ tasks = [], dayState = {}, nowText = Date.now(), calendar = briefDayFormatter() } = {}) {
  const { planned, done, pending } = dailyTaskCounts(tasks, nowText, calendar);
  return {
    morning: morningOf(planned),
    evening: eveningOf(done, pending),
    health: healthOf(dayState),
  };
}
