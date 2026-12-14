// L4 owner-scoped proactive application ports: evaluation, queue delivery and state providers.
// A5/G2-G4：重要发现读口质量闸 —— 已入队的「我注意到」若是系统结果/测试元事实/问句/寒暄，
// 读取时过滤，不计入 unread；生成侧（proactiveSpeak.memoryCandidates）同步不加这类候选。
import { listProactive as listProactiveBase } from '../proactiveQueue.js';
import { insightNoiseOf } from '../insightQuality.js';

export {evaluateProactive} from '../readModels/proactiveEvaluation.js';
export {enqueueProactive} from '../proactiveQueue.js';
export {createSceneStore} from '../sceneContext.js';
export {defaultFeedbackStore} from '../feedback.js';

export function listProactive(actor, opts = {}) {
  const r = listProactiveBase(actor, opts);
  if (!r || !r.ok) return r;
  const items = (Array.isArray(r.items) ? r.items : []).filter((it) => !it || insightNoiseOf(it.text) === null);
  return { ...r, items };
}

export function countProactive(actor, opts = {}) {
  // 与 listProactive 过滤口径一致：未读里也只数会真正展示的低质通过项。
  const r = listProactive(actor, { ...opts, markRead: false, limit: 99 });
  if (!r || !r.ok) return { ok: false, count: 0 };
  return { ok: true, count: r.items.length };
}
