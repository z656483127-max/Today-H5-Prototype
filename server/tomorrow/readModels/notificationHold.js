import { taskSignalsOf, notificationVerdict } from '../judge/notificationPolicy.js';
import { withBrake } from '../brake.js';
import { checkSuppression } from '../suppression.js';
import { timingInfer } from '../timingInfer.js';

// Query the supplied snapshot in precedence order. Timing matters only after explicit rules allow delivery.
export function entryDeliverySignals({ entry, rules, scene, hour, now }) {
  const suppression = checkSuppression(rules, { taskId: entry.taskId, topic: entry.topicKey, theme: entry.topicKey }, { now });
  return { suppression, timing: suppression.blocked ? null : timingInfer({ scene, hour, now }) };
}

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
