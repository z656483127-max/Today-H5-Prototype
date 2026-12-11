// deliveryRelay.js —— 中继层最小实现（G3 链路② P1-3，2026-12-11）
//
// Today：plannedRelay{title≤1024, body≤16384, pushedAt} → delivery{deliveryId,status,outcome,
// handedOffAt,settledAt,quarantineCode,visibleMessages[]≤10}；relay 计数 =
// {delivered,pending,quarantined,canceled,visibleMessages}；「推送不是发送，是中继」。
// 我们的现状：feed 读时判断、没有「实际投没投」的账。这里先落「计划中继 + 待定」两态，
// 不接真推送（审计 P1-3 的允许范围）；开关 TOMORROW_RELAY_V2 默认关，关时 feed 响应形状不变。
import { createHash } from 'node:crypto';

export const RELAY_STATUSES = Object.freeze(['pending', 'delivered', 'quarantined', 'canceled', 'failed']);
export const MAX_PLANNED_BODY = 16384;
export const MAX_VISIBLE_MESSAGES = 10;

const text = (value) => (typeof value === 'string' ? value : '');

// 只给「现在要呈现」的条目规划中继；defer/skip 无中继（不计入 pending）。
export function planRelay(item, { now = Date.now(), form = null } = {}) {
  if (!item || typeof item !== 'object' || item.suppressed === true) return null;
  if (!['give_now', 'give_brief'].includes(item.decision)) return null;
  const title = (text(item.title) || text(item.brief?.title) || text(item.judgment?.title) || '今日一条').slice(0, 1024);
  const body = (text(item.brief?.conclusion) || text(item.reason) || title).slice(0, MAX_PLANNED_BODY);
  return {
    title,
    body,
    pushedAt: new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now()).toISOString(),
    form: form ?? item.presentationForm ?? item.judgment?.form ?? item.judgment?.formOf ?? null,
  };
}

// 规划好的 ≠ 实际看到的：delivery 从 pending 开始，由投递侧结算（本批不接真推送）。
export function deliveryOf(item, { now = Date.now() } = {}) {
  const seed = [item?.id, item?.decision, item?.title, now].join('|');
  return {
    deliveryId: 'delivery-' + createHash('sha256').update(seed).digest('hex').slice(0, 16),
    status: 'pending',
    outcome: null,
    handedOffAt: null,
    settledAt: null,
    quarantineCode: null,
    visibleMessages: [],
  };
}

// 九态 → 中继状态（供后续真推接线；本批只在测试里用）。
export function settleRelay(delivery, { outcome, now = Date.now(), quarantineCode = null, visibleMessage = null } = {}) {
  const settledAt = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now()).toISOString();
  const next = { ...(delivery && typeof delivery === 'object' ? delivery : {}), outcome: outcome ?? null };
  if (outcome === 'push') { next.status = 'delivered'; next.settledAt = settledAt; next.handedOffAt = next.handedOffAt || settledAt; }
  else if (outcome === 'quarantined') { next.status = 'quarantined'; next.settledAt = settledAt; next.quarantineCode = quarantineCode; }
  else if (outcome === 'deferred_dnd' || outcome === 'pending') { next.status = 'pending'; }
  else if (outcome) { next.status = 'canceled'; next.settledAt = settledAt; }
  if (typeof visibleMessage === 'string' && visibleMessage && next.status === 'delivered') {
    next.visibleMessages = [...(Array.isArray(next.visibleMessages) ? next.visibleMessages : []), visibleMessage].slice(0, MAX_VISIBLE_MESSAGES);
  }
  return next;
}

// relay 计数（同 Today 的 {delivered,pending,quarantined,canceled,visibleMessages}）。
export function relayCounts(items = []) {
  const counts = { delivered: 0, pending: 0, quarantined: 0, canceled: 0, visibleMessages: 0 };
  for (const item of Array.isArray(items) ? items : []) {
    const delivery = item?.delivery;
    if (!delivery || !RELAY_STATUSES.includes(delivery.status)) continue;
    if (delivery.status === 'delivered') counts.delivered += 1;
    else if (delivery.status === 'pending') counts.pending += 1;
    else if (delivery.status === 'quarantined') counts.quarantined += 1;
    else counts.canceled += 1;
    counts.visibleMessages += Array.isArray(delivery.visibleMessages) ? delivery.visibleMessages.length : 0;
  }
  return counts;
}
