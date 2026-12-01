import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner, expectedActor } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { createSuppressionStore } from '@/server/tomorrow/suppression';
import { applyFeedGuards } from '@/server/tomorrow/riskGuards';
import { createSceneStore } from '@/server/tomorrow/sceneContext';
import { buildDecideContext, decideFeed, parseStateHeader } from '@/server/tomorrow/judge/decide';
import { feedbackSignalsOf, shouldDowngrade } from '@/server/tomorrow/judge/feedbackSignals';
import { topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { createCalendarStore } from '@/server/tomorrow/calendarStore';
import { matchSubscriptions } from '@/server/tomorrow/events/subscriptions';
import { dayStateToJudge } from '@/server/tomorrow/judge/dayStateInput';
import { readDayState } from '@/server/tomorrow/events/state';
import { feedToDeliveryState } from '@/server/tomorrow/deliveryStates';
import { tagBehavior } from '@/server/tomorrow/judge/behaviorTag';
import { calendarRelationOf } from '@/server/tomorrow/calendarRelationTime';

// A9 行为打标（additive，判定层地基）：给卡片按标题+正文打五类行为标签（规则拟合，低置信）
function behaviorOfCard(i) {
  const tag = tagBehavior({ text: (i.title || '') + ' ' + (i.brief || i.reason || '') });
  return { behavior: tag.behavior || '', behaviorLabel: tag.label || '', behaviorBasis: tag.basis || '' };
}
// D7 时间锚（additive）：卡片时间锚优先取 judgment.order.dueAt（judge4 结构化时间），退回 deferredUntil
function calendarOfCard(i) {
  const dueAt = (i.judgment && i.judgment.order && i.judgment.order.dueAt) || i.deferredUntil || null;
  const r = calendarRelationOf(dueAt);
  return { calendarRelation: r.relation, calendarDayOffset: r.dayOffset, calendarLabel: r.daysLabel };
}

export const dynamic = 'force-dynamic';

// 今日卡片：本人已保存的计划任务 → 判断单一入口 decide（judge4 v1 四参数 + 显式信号优先链，见 server/tomorrow/judge/decide.js）。
// 主 feed 只放「给出的」（keep/reform）；延后/不给带 judgment.group，前端放进「今天没说的」（可唤醒/撤回）。
// 情境 4 档（work/commute/home/rest，C3 方案 A：sceneContext.SCENES 为唯一真源；home=保持）。
// 读口零写入（GET 不写盘）：反馈快照 / 屏蔽规则 / 场景 / 唤醒表各读一次（K5 4N→1 不回归）。
// 兼容：保留旧字段 decision/reason/brief/feedbackItems；新增 judgment{engine,version,verdict,form,code,group,reasons,steps,params,tags}。
// 新增 matchedSubscriptions（additive，旧客户端无感）：订阅匹配以事件流为准，feed 卡片未逐条标注 channel/depth 时为空。
// 新增 subscriptionDispatch（additive，仅在有命中时给）：命中订阅 id → 分发描述，订阅匹配从「留痕」升级为「按域分发」的最小落地（不动 judge/ 内部）。
// 偏好「简洁」仍生效（applyPrefsToDecision 同口径：keep→reform）；屏蔽链拦截位置不变（最后、可撤回）。
// 新增 deliveryState（additive，每张卡片）：feedToDeliveryState 按卡片四态 decision 映射九态投递状态
//   （give_now→push / give_brief→pending / later→deferred_dnd / skip 或 suppressed→suppressed / 无 judgment→unknown）。

// ---- 订阅匹配（宪法「判断是配出来的」最小落地）----
// feed 卡片未逐条标注 channel/depth：task 卡片=plan、feedback 卡片=feedback；进入 feed 即已投递 → depth 一律按 mid+（mid）。
// 取不到口径的卡片跳过；一个都取不到时如实返回空数组，并带 note 说明（订阅匹配以事件流为准）。
const SUBSCRIPTION_NOTE = '订阅匹配以事件流为准，feed 卡片未逐条标注时为空';

// 卡片 → 事件 channel（task 卡片=plan、feedback 卡片=feedback；取不到返回 null）
function channelOfFeedCard(card) {
  if (!card || typeof card !== 'object') return null;
  if (card.executionStatus !== undefined || (card.judgment && typeof card.judgment === 'object')) return 'plan';
  if (card.feedbackId || card.feedbackKind || card.kind === 'feedback') return 'feedback';
  return null;
}

// feed 卡片 → matchSubscriptions 汇总（去重，保持订阅表顺序）。有投递的都算 mid+：depth='mid'。
function subscriptionsOfFeed(items) {
  const ids = new Set();
  for (const card of Array.isArray(items) ? items : []) {
    const channel = channelOfFeedCard(card);
    if (!channel) continue;
    for (const id of matchSubscriptions({ channel, depth: 'mid', tags: {} })) ids.add(id);
  }
  return { ids: [...ids] };
}

// ---- 订阅分发语义（dispatch）：命中订阅 id → 分发描述常量表（「按域分发」最小落地，只描述信息去向）----
const SUBSCRIPTION_DISPATCH = {
  'judge.feed': '该卡片进入今日页',
  'relation.recent': '关系近况已更新',
  'state.counters': '全局计数+1',
  'memory.index': '可入记忆索引',
  'insight.candidates': '纳入照见候选扫描',
};

// 命中的订阅 id → 分发描述（保持订阅表顺序；只给命中项，表外 id 防御性跳过——订阅表是唯一真源）
function dispatchOfSubscriptionHits(ids) {
  const out = {};
  for (const id of Array.isArray(ids) ? ids : []) {
    const d = SUBSCRIPTION_DISPATCH[id];
    if (d) out[id] = d;
  }
  return out;
}

// ---- 反馈回流降档（学习闭环最后一环）：卡片主题命中 7 天内 not_interested 信号 → 降一档 ----
// 审核修正（F）：只降一档且幂等——只映射 give_now→give_brief；H3 影子机制（decide.js 内部）已把
// give_now 降为 give_brief 的，这里不再匹配（give_brief 不在 map），净效果恒为「一档」，不会连降两档。
const FEEDBACK_DOWNGRADE = { give_now: 'give_brief' };
const FEEDBACK_DOWNGRADE_VERDICT = { give_now: 'reform' };
const FEEDBACK_DOWNGRADE_TEXT = '反馈回流：你最近对该主题说过「不要」→ 已降档（可撤回）';

function downgradeForFeedback(item) {
  if (!item || typeof item !== 'object') return item;
  const next = FEEDBACK_DOWNGRADE[item.decision];
  if (!next) return item;
  const j = item.judgment && typeof item.judgment === 'object' ? item.judgment : {};
  const reason = { code: 'feedback_downgrade', role: 'modifier', text: FEEDBACK_DOWNGRADE_TEXT, revocable: true };
  return {
    ...item,
    decision: next,
    reason: (item.reason ? item.reason + '；' : '') + FEEDBACK_DOWNGRADE_TEXT,
    judgment: {
      ...j,
      decision: next,
      verdict: FEEDBACK_DOWNGRADE_VERDICT[item.decision],
      form: next === 'give_brief' ? 'one' : 'full',
      reasons: [...(Array.isArray(j.reasons) ? j.reasons : []), reason],
    },
  };
}

export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const actor = expectedActor();
  let suppressionRules = [];
  let suppressionStoreOk = true;
  try { suppressionRules = createSuppressionStore().list(actor, { includeRevoked: false }).rules; } catch (_) { suppressionStoreOk = false; }
  let scene = null;
  try { scene = createSceneStore().get(actor).scene; } catch (_) { scene = null; }
  // ---- 判断调用段（≤15 行）：取数 → 单一入口 decide ----
  const all = store.tasks.list({ limit: 50 });
  const tasks = all.filter((t) => t.taskType === 'plan' && t.result && t.result.title);
  // 全局状态接判断（G4-G7）：读 day_state → dayStateToJudge 合并进 header（judge 认识即生效，不识别也在响应留痕）
  let dayStateApplied = {};
  try {
    const ds = readDayState({ actor, fields: ['relationRecent', 'mood', 'bodyState', 'interrupted'] });
    if (ds && ds.ok) dayStateApplied = dayStateToJudge({ dayStateValues: ds.values });
  } catch(_) { dayStateApplied = {}; }
  const fbSnapshot = defaultFeedbackStore().fresh();
  const ctx = buildDecideContext({
    actor, tasks: all, prefs: store.explicitPrefs.listByOwner(actor), fbSnapshot,
    suppressionRules, scene, header: { ...parseStateHeader(request.headers.get('x-tomorrow-state')), ...dayStateApplied },
    calendarEntries: createCalendarStore().list({ actor }),
  });
  const judged = decideFeed(tasks, ctx);
  // ---- /判断调用段 ----
  // ---- 反馈回流后处理（学习闭环最后一环）：decideFeed 之后、返回之前对 items 降档（不改 judge 内部）----
  const feedbackSignals = feedbackSignalsOf({ feedbacks: fbSnapshot.listFeedback({ actor }) });
  const taskTopicKeys = new Map(tasks.map((t) => [t.id, topicKey(topicTextOfTask(t))]));
  const feedbackNow = Date.now();
  judged.items = judged.items.map((it) => {
    const key = taskTopicKeys.get(it.id);
    const signal = key ? feedbackSignals[key] : null;
    return signal && shouldDowngrade({ signal, now: feedbackNow }) ? downgradeForFeedback(it) : it;
  });
  const guarded = applyFeedGuards(judged.items);
  // ---- 订阅匹配组装：feed 卡片 → matchSubscriptions 汇总（只加字段，不改 items）----
  const subscriptionMatch = subscriptionsOfFeed(guarded.items);
  const payload = {
    object: 'feed',
    // 九态投递映射（additive）：卡片级四态 decision → deliveryState（suppressed 由屏蔽链压住标记给出）
    // 五层补项（additive）：A9 行为打标（inform/warn/feedback/answer/wait）+ D7 时间锚（past/today/future+dayOffset）
    items: guarded.items.map((i) => ({
      ...i,
      deliveryState: feedToDeliveryState({ verdict: i.decision, suppressed: i.suppressed }),
      ...behaviorOfCard(i),
      ...calendarOfCard(i),
    })),
    guards: guarded.summary,
    judgment: { ...judged.state, counts: judged.counts, silent: judged.silent },
    mode: 'rule',
    modeLabel: '规则版判断（judge4 v1 · 标签为规则拟合）',
    suppressions: { active: suppressionRules.length, matched: judged.items.filter((x) => x.suppressed).length, storeOk: suppressionStoreOk },
    matchedSubscriptions: subscriptionMatch.ids,
    dayStateApplied,
  };
  if (subscriptionMatch.ids.length) {
    payload.subscriptionDispatch = dispatchOfSubscriptionHits(subscriptionMatch.ids);
  } else {
    payload.note = SUBSCRIPTION_NOTE;
  }
  return NextResponse.json(payload);
}
