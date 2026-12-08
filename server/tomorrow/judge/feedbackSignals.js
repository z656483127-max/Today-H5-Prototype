// feedbackSignals.js —— 反馈回流信号聚合（学习闭环最后一环）。
// judge4 读反馈信号调判断：把反馈列表按主题（theme=topicKey）聚合成可判定的降档信号。
// 纯函数（无 IO）：feed route 传反馈快照，本模块只聚合与判定；now 可注入以便测试（缺省取当前时间）。
// 降档口径：最近 7 天内该主题被说过「不要」（not_interested）→ shouldDowngrade 为真 → 卡片降一档。
//
// P0-5（DSH 2026-12-08 采集→判断审计 #5/#6）：生产唯一 12 项枚举是卡片反馈原因码
// （cardFeedbackReasons.js，此前只落库/展示、不回判）。这里把 12 类原因归成 5 条归属轴，并给出推送动作：
//   归属轴 = 这条反馈该改什么（内容/相关性/选量/表述/紧急程度/产品）；
//   动作   = 还推不推（skip 不推 / brief 降档 / none 不改内容判断）。
// 分类结果因此真正进入判断层：内容有误/缺依据/不连贯/与我无关 → 该主题不再推；选得过多/表述不清/
// 紧急程度表达不当 → 降一档呈现；嫌少（under_selected）与功能异常类（bug/effect/unresolved/
// non_actionable）不拿来做"内容不推"的理由（归因到产品/选量问题）。
export const SIGNAL_WINDOW_MS = 7 * 24 * 3600 * 1000; // 最近 7 天

const isObj = (v) => !!v && typeof v === 'object';
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export const FEEDBACK_REASON_ATTRIBUTION = Object.freeze({
  incorrect: Object.freeze({ axis: 'content', action: 'skip' }),
  unsupported_fact: Object.freeze({ axis: 'content', action: 'skip' }),
  incoherent: Object.freeze({ axis: 'content', action: 'skip' }),
  irrelevant: Object.freeze({ axis: 'relevance', action: 'skip' }),
  over_selected: Object.freeze({ axis: 'volume', action: 'brief' }),
  under_selected: Object.freeze({ axis: 'volume', action: 'none' }),
  poor_wording: Object.freeze({ axis: 'presentation', action: 'brief' }),
  wrong_urgency_expression: Object.freeze({ axis: 'timing', action: 'brief' }),
  bug: Object.freeze({ axis: 'product', action: 'none' }),
  effect: Object.freeze({ axis: 'product', action: 'none' }),
  unresolved: Object.freeze({ axis: 'product', action: 'none' }),
  non_actionable: Object.freeze({ axis: 'product', action: 'none' }),
});
export const FEEDBACK_AXIS_LABEL = Object.freeze({
  content: '内容有误', relevance: '与我无关', volume: '选量', presentation: '表述', timing: '紧急程度', product: '产品问题',
});
const ACTION_RANK = Object.freeze({ skip: 3, brief: 2, none: 1 });

// 12 类原因码（数组）→ 归属：{ action:'skip'|'brief'|'none', axis, label, codes, counts, axes }
// 无合法原因码 → null（老反馈只有 kind，沿用既有 kind 口径，不被新分类改写）。
export function feedbackAttributionOf(reasonCodes = []) {
  const counts = {};
  for (const code of Array.isArray(reasonCodes) ? reasonCodes : []) {
    if (typeof code !== 'string' || !hasOwn(FEEDBACK_REASON_ATTRIBUTION, code)) continue;
    counts[code] = (counts[code] || 0) + 1;
  }
  const codes = Object.keys(counts);
  if (!codes.length) return null;
  const axes = {};
  let best = null;
  let bestCodes = [];
  for (const code of codes) {
    const attr = FEEDBACK_REASON_ATTRIBUTION[code];
    axes[attr.axis] = (axes[attr.axis] || 0) + 1;
    const rank = ACTION_RANK[attr.action];
    if (!best || rank > ACTION_RANK[best.action]) { best = attr; bestCodes = [code]; }
    else if (rank === ACTION_RANK[best.action]) bestCodes.push(code);
  }
  return { action: best.action, axis: best.axis, label: FEEDBACK_AXIS_LABEL[best.axis] || '反馈',
    codes: bestCodes, counts, axes };
}

// 聚合时同时累计原因码（P0-5）：只累计合法 12 类原因码，非法/缺省不猜。
function reasonCodesOf(f) {
  const out = [];
  const raw = f && f.reasonCode;
  if (typeof raw === 'string' && hasOwn(FEEDBACK_REASON_ATTRIBUTION, raw)) out.push(raw);
  return out;
}

function tsOf(createdAt) {
  if (typeof createdAt === 'number' && Number.isFinite(createdAt)) return createdAt;
  if (typeof createdAt === 'string' && createdAt) {
    const t = new Date(createdAt).getTime();
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

// 反馈列表 → { topicKey: { notInterested, dismissed, ratedDown, reasonCodes, lastAt } }
// 按 theme 聚合（theme 即 topicKey）；只统计最近 7 天，7 天外忽略。
// notInterested/dismissed/ratedDown 为次数；reasonCodes 为 12 类原因计数；lastAt 为窗口内最近一次反馈时间（epoch-ms）。
export function feedbackSignalsOf({ feedbacks = [], now = Date.now() } = {}) {
  const nowMs = typeof now === 'function' ? now() : now;
  const cutoff = Number.isFinite(nowMs) ? nowMs - SIGNAL_WINDOW_MS : -Infinity;
  const out = {};
  for (const f of Array.isArray(feedbacks) ? feedbacks : []) {
    if (!f || typeof f !== 'object') continue;
    const theme = f.theme;
    if (typeof theme !== 'string' || !theme) continue;
    const ts = tsOf(f.createdAt);
    if (!Number.isFinite(ts) || ts < cutoff) continue; // 7 天外忽略
    const sig = out[theme] || (out[theme] = { notInterested: 0, dismissed: 0, ratedDown: 0, reasonCodes: {}, lastAt: 0 });
    if (f.kind === 'not_interested') sig.notInterested += 1;
    else if (f.kind === 'dismiss') sig.dismissed += 1;
    else if (f.kind === 'rating' && f.rating === 'down') sig.ratedDown += 1;
    for (const code of reasonCodesOf(f)) sig.reasonCodes[code] = (sig.reasonCodes[code] || 0) + 1;
    if (ts > sig.lastAt) sig.lastAt = ts;
  }
  return out;
}

// 该主题的 12 类归因（无合法原因码 → null，老口径不变）。
export function feedbackAttributionFor(signal) {
  if (!isObj(signal) || !isObj(signal.reasonCodes)) return null;
  return feedbackAttributionOf(Object.keys(signal.reasonCodes));
}

// 是否降档：该主题最近 7 天被说「不要」（not_interested ≥ 1）→ 降档；老反馈无原因码时口径不变。
// P0-5：带 12 类原因码时按归因动作——内容/相关性/选量偏多/表述/紧急程度 → 降档；
// 嫌少（under_selected）与产品问题类（bug/effect/unresolved/non_actionable）→ 不因内容降档。
export function shouldDowngrade({ signal, now = Date.now() } = {}) {
  if (!isObj(signal)) return false;
  const attr = feedbackAttributionFor(signal);
  if (attr) {
    if (attr.action === 'none') return false;
  } else if (!(signal.notInterested >= 1)) return false;
  const nowMs = typeof now === 'function' ? now() : now;
  if (!Number.isFinite(nowMs)) return false;
  const lastAt = Number.isFinite(signal.lastAt) ? signal.lastAt : 0;
  const age = nowMs - lastAt;
  return Number.isFinite(age) && age >= 0 && age < SIGNAL_WINDOW_MS;
}

// 推送动作（P0-5，决定"推不推"）：'skip' 不推 / 'brief' 降一档 / 'none' 不改。
// 老反馈（无原因码，kind 驱动）沿用既有"降一档"口径：'brief'。
export function feedbackPushOf({ signal, now = Date.now() } = {}) {
  if (!shouldDowngrade({ signal, now })) return 'none';
  const attr = feedbackAttributionFor(signal);
  if (!attr) return 'brief';
  return attr.action === 'none' ? 'none' : attr.action;
}

