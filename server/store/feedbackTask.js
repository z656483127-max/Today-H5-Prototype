import { storeForOwner } from '../tomorrow/authn/ownerStore.js';
import { topicKey, topicTextOfTask } from '../tomorrow/feedbackShadow.js';

// The feedback caller may only derive a topic from a task visible to the actor.
export function readFeedbackTask(actor, id) {
  const task = storeForOwner(actor).tasks.get(id);
  return task ? {qualityTopic:topicKey(topicTextOfTask(task))} : null;
}
