import { taskSignalsOf, notificationVerdict } from '../judge/notificationPolicy.js';
import { withBrake } from '../brake.js';

// Both Feed and push read the owner's disposition and active feedback from the same request snapshot.
export function readTaskSignals(task, { fbS, actor, now }) {
  const key = { taskId: task.id, actor };
  const record = fbS.getTaskState(key) || { state: 'pending' };
  return taskSignalsOf(task, record, fbS.feedbackKindsFor(key), now);
}

// Direct readers receive the historical negotiable-hold representation. The push workflow can inject
// its own encoding without asking the judgment policy to know a button, URI or update mechanism.
export function notificationHoldForTask(task, ctx, describe = withBrake) {
  const verdict = notificationVerdict(task, ctx, readTaskSignals(task, ctx));
  return describe(task.id, verdict);
}
