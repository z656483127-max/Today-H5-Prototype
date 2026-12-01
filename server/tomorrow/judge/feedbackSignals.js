// feedbackSignals.js —— 反馈回流信号聚合（学习闭环最后一环）。
// judge4 读反馈信号调判断：把反馈列表按主题（theme=topicKey）聚合成可判定的降档信号。
// 纯函数（无 IO）：feed route 传反馈快照，本模块只聚合与判定；now 可注入以便测试（缺省取当前时间）。
// 降档口径：最近 7 天内该主题被说过「不要」（not_interested）→ shouldDowngrade 为真 → 卡片降一档。

export const SIGNAL_WINDOW_MS = 7 * 24 * 3600 * 1000; // 最近 7 天

function tsOf(createdAt) {
  if (typeof createdAt === 'number' && Number.isFinite(createdAt)) return createdAt;
  if (typeof createdAt === 'string' && createdAt) {
    const t = new Date(createdAt).getTime();
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

// 反馈列表 → { topicKey: { notInterested, dismissed, ratedDown, lastAt } }
// 按 theme 聚合（theme 即 topicKey）；只统计最近 7 天，7 天外忽略。
// notInterested/dismissed/ratedDown 为次数；lastAt 为窗口内最近一次反馈时间（epoch-ms）。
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
    const sig = out[theme] || (out[theme] = { notInterested: 0, dismissed: 0, ratedDown: 0, lastAt: 0 });
    if (f.kind === 'not_interested') sig.notInterested += 1;
    else if (f.kind === 'dismiss') sig.dismissed += 1;
    else if (f.kind === 'rating' && f.rating === 'down') sig.ratedDown += 1;
    if (ts > sig.lastAt) sig.lastAt = ts;
  }
  return out;
}

// 是否降档：该主题最近 7 天被说「不要」（not_interested ≥ 1）→ 降档。
export function shouldDowngrade({ signal, now = Date.now() } = {}) {
  if (!signal || typeof signal !== 'object') return false;
  if (!(signal.notInterested >= 1)) return false;
  const nowMs = typeof now === 'function' ? now() : now;
  if (!Number.isFinite(nowMs)) return false;
  const lastAt = Number.isFinite(signal.lastAt) ? signal.lastAt : 0;
  const age = nowMs - lastAt;
  return Number.isFinite(age) && age >= 0 && age < SIGNAL_WINDOW_MS;
}
