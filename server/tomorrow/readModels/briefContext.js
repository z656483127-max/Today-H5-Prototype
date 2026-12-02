import { normalizeTopicText } from '../judge/topicText.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { createSceneStore } from '../sceneContext.js';
import { CONTEXTS } from '../contextDecision.js';
import { inferCapacity } from '../capacityInfer.js';

export function readBriefContext(actor) {
  const store = storeForOwner(actor);
  const savedScene = createSceneStore().get(actor).scene;
  const scene = CONTEXTS.includes(savedScene) ? savedScene : 'work';
  const tasks = store.tasks.list({ limit: 50 }).filter(task => task.taskType === 'plan' && task.result?.title);
  const pendingCount = tasks.filter(task => (task.disposition || 'pending') === 'pending').length;
  const todayDoneCount = tasks.filter(task => task.disposition === 'done').length;
  const cap = inferCapacity({ pendingCount, todayDoneCount, scene, hour: null });
  return { tasks, scene, cap, capacity: cap.ok ? cap.capacity : 'enough',
    prefs: store.explicitPrefs.listByOwner(actor), fb: defaultFeedbackStore() };
}

export function recurringTopics(tasks) {
  // L1 事实回溯：同主题任务计数（count≥2 才列，只给事实）
  const topicCounts = new Map();
  for (const t of tasks) {
    const key = normalizeTopicText((t.description || '') + ' ' + ((t.result && t.result.title) || ''));
    if (key && key.length >= 2) topicCounts.set(key, (topicCounts.get(key) || 0) + 1);
  }
  return [...topicCounts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([topic, count]) => ({ topic, count }));
}
