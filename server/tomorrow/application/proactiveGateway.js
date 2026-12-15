// L4 owner-scoped proactive application ports: evaluation, queue delivery and state providers.
// A5/G2-G4：重要发现读口质量闸 —— 已入队的「我注意到」若是系统结果/测试元事实/问句/寒暄，
// 读取时过滤，不计入 unread；生成侧（proactiveSpeak.memoryCandidates）同步不加这类候选。
import { listProactive as listProactiveBase } from '../proactiveQueue.js';
import { insightNoiseOf, inspectImportantDiscoveryItem, cleanInsightPunctuation } from '../insightQuality.js';

export {evaluateProactive} from '../readModels/proactiveEvaluation.js';
export {enqueueProactive} from '../proactiveQueue.js';
export {createSceneStore} from '../sceneContext.js';
export {defaultFeedbackStore} from '../feedback.js';

export function listProactive(actor, opts = {}) {
  const r = listProactiveBase(actor, opts);
  if (!r || !r.ok) return r;
  const items = (Array.isArray(r.items) ? r.items : [])
    .filter((it) => {
      if (!it) return false;
      // 只有记忆类 nudge（「你刚记下一条重要发现…」）才走重要发现质量闸；
      // 到点提醒/提议的句子本身含「是否开始」等问句词，不能当低质洞察滤掉。
      if (it.kind !== 'nudge') return true;
      if (insightNoiseOf(it.text) !== null) return false;
      // R7.1/D9：旧队列里「重要发现」若是简单偏好/静态身份事实 → 不再展示（只过滤，不删队列）。
      return inspectImportantDiscoveryItem(it.text).keep;
    })
    // R7.1/D9：清洗「。，」叠标点（旧入队文案也一样修好）。
    .map((it) => (typeof it.text === 'string' && it.text ? { ...it, text: cleanInsightPunctuation(it.text) } : it));
  return { ...r, items };
}

export function countProactive(actor, opts = {}) {
  // 与 listProactive 过滤口径一致：未读里也只数会真正展示的低质通过项。
  const r = listProactive(actor, { ...opts, markRead: false, limit: 99 });
  if (!r || !r.ok) return { ok: false, count: 0 };
  return { ok: true, count: r.items.length };
}
