import { readFeedInputs, readJudgedFeed } from '../readModels/feed.js';
import { createBrakeStore } from '../brake.js';
import { reviewNotificationBrake } from '../brakePolicy.js';
import { applyScene } from '../contracts/scenes.js';
import { matchSubscriptions } from '../events/subscriptions.js';
import { feedToDeliveryState } from '../deliveryStates.js';
import { deliveryJudgmentOf } from '../deliveryOutcome.js';
import { planRelay, deliveryOf, relayCounts } from '../deliveryRelay.js';
import { actOutcomeV2Enabled, relayV2Enabled, admissionVisibilityEnabled } from '../pipelineFlags.js';
import { rewriteRecipe, rewriteSlotText } from '../recipeRewrite.js';
import { feedResponse } from '../presentation/feedResponse.js';
import { escapedBytesOf, P6_MAX_BYTES, truncateMiddle } from '../textTruncate.js';

// P6 强制截断接线（1MiB / JSON 转义字节口径）：feed 卡片文本进入下游（前端 body）前统一截断，
// 超长原文不再原样透传；截断带显式标记（truncateMiddle 的「…（中间省略 N 字符）…」）并可观测（body.truncation）。
// 放在 application(L4)→textTruncate(L3)，不新增 presentation(L5)→L3 的跨层边。
function truncateCardText(value, at, items) {
  if (typeof value === 'string') {
    const escaped = escapedBytesOf(value);
    if (escaped <= P6_MAX_BYTES) return value;
    const cut = truncateMiddle(value, P6_MAX_BYTES);
    if (!cut.truncated) return value;
    items.push({ path: at, keptBytes: cut.keptBytes, droppedBytes: escaped - cut.keptBytes });
    return cut.text;
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) => truncateCardText(entry, at + '[' + index + ']', items));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = truncateCardText(value[key], at + '.' + key, items);
    return out;
  }
  return value;
}

// 契约：对 body.items 递归所有字符串做 P6 截断；发生截断时 body.truncation 必须存在。
function truncateFeedBody(body) {
  if (!body || !Array.isArray(body.items)) return body;
  const truncated = [];
  const items = body.items.map((item, index) => truncateCardText(item, 'items[' + index + ']', truncated));
  if (!truncated.length) return body;
  return { ...body, items, truncation: { truncated: true, count: truncated.length, items: truncated } };
}

function matchFeedSubscriptions(items) {
  const ids = new Set();
  for (const card of items) {
    let channel;
    if (card.executionStatus !== undefined || (card.judgment && typeof card.judgment === 'object')) channel = 'plan';
    else if (card.feedbackId || card.feedbackKind || card.kind === 'feedback') channel = 'feedback';
    if (!channel) continue;
    for (const id of matchSubscriptions({ channel, depth: 'mid', tags: {} })) ids.add(id);
  }
  return [...ids];
}

function prepareDelivery(items, actor, scene, now) {
  const eligible = items.filter(item => ['give_now', 'give_brief'].includes(item.decision) && !item.suppressed);
  const result = rewriteRecipe({ actor, scene, now, candidates: eligible.map(item => ({ id: item.id, fact: item.brief.conclusion })) });
  const forms = new Map(eligible.map(item => [item.id, item.judgment.form]));
  const recipe = result.ok ? { ...result.recipe, slots: result.recipe.slots.map(slot =>
    forms.get(slot.candidateId) === 'one' ? { ...slot, form: 'one' } : slot) } : null;
  const slots = new Map((recipe?.slots || []).map(slot => [slot.candidateId, slot.form]));
  /* 场景呈现变换接线（B1a #38）：通勤时 give_now → 一句话；休息时 give_now → 压后。
     场景来自场景库（用户手动切换），规则版非环境感知——如实标注在 reason 里。 */
  const sceneAdjusted = items.map(item => {
    if (!scene || item.decision !== 'give_now' || item.suppressed) return item;
    const reasonText = typeof item.reason === 'string' ? item.reason : (item.reason && (item.reason.text || '') || '');
    const r = applyScene({ scene, decision: item.decision, reason: reasonText });
    if (r.decision === item.decision) return item;
    return { ...item, decision: r.decision, reason: r.reason, sceneApplied: scene,
      ...(r.decision === 'give_brief' ? { presentationForm: 'one' } : {}) };
  });
  const mapped = sceneAdjusted.map(item => {
    const judgment = actOutcomeV2Enabled()
      ? deliveryJudgmentOf(item, { importance: item.judgment && item.judgment.importance })
      : null;
    const relay = relayV2Enabled() ? planRelay(item, { now, form: slots.has(item.id) ? slots.get(item.id) : undefined }) : null;
    return {
      ...item,
      ...(slots.has(item.id) ? { presentationForm: slots.get(item.id) } : {}),
      // G3 ③（开关）：give_brief→push、skip 按原因分 no_delivery/suppressed/not_run/canceled/quarantined；
      // 关时仍走原 feedToDeliveryState（行为逐字不变）。
      deliveryState: judgment ? judgment.actOutcome
        : feedToDeliveryState({ verdict: item.decision, suppressed: item.suppressed, code: item.judgment && item.judgment.code }),
      ...(judgment ? { actOutcome: judgment.actOutcome, actReasonCode: judgment.actReasonCode,
        importance: judgment.importance, selection: judgment.selection } : {}),
      ...(relay ? { plannedRelay: relay, delivery: deliveryOf(item, { now }) } : {}),
    };
  });
  return {
    recipe, recipeStatus: { ok: result.ok, ...(result.code ? { code: result.code, message: result.message } : {}) },
    items: mapped,
    ...(relayV2Enabled() ? { relay: relayCounts(mapped) } : {}),
  };
}

function readFeedBaseline(actor, stateHeader, options) {
  const input = readFeedInputs(actor, stateHeader, options);
  if (!input.ok) return { status: 503, body: input.body };
  const { tasks, fbSnapshot, suppressionRules, scene } = input;
  const brakeReviews = new Map();
  // R7.2 QA hotfix（feed cursor 409）：读取可注入 now（feedBatches 翻页时用 cursor.at 固定同一轮 now），
  // 否则 deliveryId/plannedRelay.pushedAt 每次 Date.now() 都变，批次 cursor 的 fingerprint 必判 snapshot_changed。
  const injectedNow = Number(options && (options.now !== undefined ? options.now : options.nowMs));
  const brakeNow = Number.isFinite(injectedNow) ? injectedNow : Date.now();
  const store = createBrakeStore({ now: () => brakeNow });
  try {
    for (const task of tasks) {
      const gate = reviewNotificationBrake(task, { actor, now: brakeNow, fbS: fbSnapshot, suppressionRules },
        { scene: scene || 'work', store });
      brakeReviews.set(task.id, gate);
    }
  } catch {
    return { status: 503, body: { ok: false, code: 'brake.storage_error', message: '无法读取协商记录，请稍后重试' } };
  }
  const judged = readJudgedFeed(input, brakeReviews);
  const delivery = prepareDelivery(judged.items, actor, scene, brakeNow);
  const body = feedResponse({ ...judged, ...delivery, matchedSubscriptions: matchFeedSubscriptions(judged.items),
    brakes: [...brakeReviews.values()].filter(gate => gate?.hold || gate?.overridden) });
  // G3 链路② P1-7：读侧显式标注「是否经过 L1 准入」（开关默认关，响应形状不变）。
  const withAdmission = admissionVisibilityEnabled()
    ? { ...body, admission: {
      pipeline: input.routedMode ? 'candidate_pipeline' : 'task_table',
      note: input.routedMode ? null : '未经 L1 准入：feed 直读任务表（默认态）',
    } }
    : body;
  // 视图标记（additive）：view=today 时显式告诉调用方这是「今日浏览」数据源；默认推送语义不带该字段。
  const marked = input.view === 'today' ? { ...withAdmission, view: 'today' } : withAdmission;
  return { status: 200, body: truncateFeedBody(marked) };
}


async function rewriteFeedText(result, actor, options) {
  if (result.status !== 200) return result;
  const scene = result.body.recipe?.scene || 'work';
  const items = [];
  const texts = new Map();
  for (const item of result.body.items) {
    const presented = ['give_now', 'give_brief'].includes(item.decision) && item.suppressed !== true;
    const rewritten = await rewriteSlotText({ actor, scene,
      candidate: { id: item.id, fact: item.brief?.conclusion }, llm: presented ? options?.llm : undefined });
    const text = { text: rewritten.text, textBasis: rewritten.basis };
    if (rewritten.fallbackReason) text.textFallbackReason = rewritten.fallbackReason;
    texts.set(item.id, rewritten);
    items.push({ ...item, ...text });
  }
  const recipe = result.body.recipe ? { ...result.body.recipe, slots: result.body.recipe.slots.map(slot => {
    const text = texts.get(slot.candidateId);
    return text ? { ...slot, text: text.text, basis: text.basis,
      ...(text.fallbackReason ? { fallbackReason: text.fallbackReason } : {}) } : slot;
  }) } : result.body.recipe;
  return { ...result, body: truncateFeedBody({ ...result.body, items, recipe }) };
}

export function readTodayFeed(actor, stateHeader, options) {
  if (arguments.length < 3) return readFeedBaseline(actor, stateHeader);
  return Promise.resolve().then(() => rewriteFeedText(readFeedBaseline(actor, stateHeader, options), actor, options));
}
