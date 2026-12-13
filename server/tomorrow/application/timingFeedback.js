// 提醒时机反馈（cc 2026-12-09，对齐 Today「发送时机合适吗？时机合适 / 时机不合适」）应用层门面。
// 记一条 → 推送判断（brakePolicy 经 readModels/pushInputs 读口径）下次就按它挪时段；读 = 学到了什么（哪些时段要避开、提前量建议）。
import { createTimingFeedbackStore } from '../timingFeedbackStore.js';
import { timingProfileOf, TIMING_BUCKETS } from '../timingProfile.js';
import { businessTimeZone } from '../businessDay.js';

export function recordTimingFeedback(actor, body, { store = createTimingFeedbackStore() } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const r = store.record(actor, { targetKind: b.targetKind, targetId: b.targetId, verdict: b.verdict, reason: b.reason ?? null, deliveredAt: b.deliveredAt ?? null });
  if (!r.ok) return r;
  return { ok: true, item: r.item, learned: learnedTiming(actor, { store }) };
}

export function learnedTiming(actor, { store = createTimingFeedbackStore(), now = Date.now() } = {}) {
  // fail-closed：存储读取失败不能被伪装成「n:0 = 用户从未反馈」。优先用显式结果读口（listResult）；
  // 老 store 注入（只有 list）保持兼容。
  const cur = typeof store.listResult === 'function'
    ? store.listResult(actor)
    : { ok: true, items: store.list(actor) };
  if (!cur.ok) {
    const error = new Error(cur.message || '时机反馈暂时读不了');
    error.code = cur.code || 'storage_error';
    throw error;
  }
  const p = timingProfileOf(cur.items, { now, zone: businessTimeZone() });
  return { object: 'timing.learned', n: p.n, avoid: p.avoid, leadShift: p.leadShift,
    buckets: TIMING_BUCKETS.map((b) => ({ name: b.name, from: b.from, to: b.to, ...p.buckets[b.name] })) };
}

// 导出我的数据：本人的时机反馈原始记录（不带 actor）
export function timingFeedbackForExport(actor, { store = createTimingFeedbackStore() } = {}) {
  // B3（2026-12-13 DSH）：导出必须 fail-closed——存储读不了时 throw storage_error（导出路由回 503），
  // 不能静默当空数组（否则用户以为数据丢了/以为从来没有）。
  const cur = typeof store.listResult === 'function' ? store.listResult(actor) : { ok: true, items: store.list(actor) };
  if (!cur.ok) throw Object.assign(new Error(cur.message || '时机反馈暂时读不了'), { code: cur.code || 'storage_error' });
  return cur.items.map(({ actor: _a, ...row }) => row);
}
