import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner, expectedActor } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { createSuppressionStore } from '@/server/tomorrow/suppression';
import { applyFeedGuards } from '@/server/tomorrow/riskGuards';
import { createSceneStore } from '@/server/tomorrow/sceneContext';
import { buildDecideContext, decideFeed, parseStateHeader } from '@/server/tomorrow/judge/decide';
import { createCalendarStore } from '@/server/tomorrow/calendarStore';
import { matchSubscriptions } from '@/server/tomorrow/events/subscriptions';
import { dayStateToJudge } from '@/server/tomorrow/judge/dayStateInput';
import { readDayState } from '@/server/tomorrow/events/state';
import { feedToDeliveryState } from '@/server/tomorrow/deliveryStates';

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
  const ctx = buildDecideContext({
    actor, tasks: all, prefs: store.explicitPrefs.listByOwner(actor), fbSnapshot: defaultFeedbackStore().fresh(),
    suppressionRules, scene, header: { ...parseStateHeader(request.headers.get('x-tomorrow-state')), ...dayStateApplied },
    calendarEntries: createCalendarStore().list({ actor }),
  });
  const judged = decideFeed(tasks, ctx);
  // ---- /判断调用段 ----
  const guarded = applyFeedGuards(judged.items);
  // ---- 订阅匹配组装：feed 卡片 → matchSubscriptions 汇总（只加字段，不改 items）----
  const subscriptionMatch = subscriptionsOfFeed(guarded.items);
  const payload = {
    object: 'feed',
    // 九态投递映射（additive）：卡片级四态 decision → deliveryState（suppressed 由屏蔽链压住标记给出）
    items: guarded.items.map((i) => ({ ...i, deliveryState: feedToDeliveryState({ verdict: i.decision, suppressed: i.suppressed }) })),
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
