// 提醒时机反馈学到的口径（cc 2026-12-09，对齐 Today「发送时机合适吗？时机合适 / 时机不合适」wasTimingRight）【shared-contract，纯函数零依赖】
// 他对一条推送/提醒点了「时机不合适」→ 记下那条是几点到的；同一时段攒够不合适（≥2 次且不合适 ≥ 合适的 2 倍）→ 这个时段先不主动推，
// 挪到下一个他没嫌弃过的时段。到点/快到点（2 小时内）的提醒不受影响——时间本身就是内容，不能因为时段挪走。
// 「太早 / 太晚」另记：提前量的建议（给到期提醒用；不自动改他设的时间）。

export const TIMING_BUCKETS = Object.freeze([
  ['深夜', 0, 6], ['早上', 6, 9], ['上午', 9, 12], ['中午', 12, 14], ['下午', 14, 18], ['傍晚', 18, 21], ['晚上', 21, 24],
].map(([name, from, to]) => Object.freeze({ name, from, to })));
export const TIMING_VERDICTS = Object.freeze(['well', 'poor']);
export const TIMING_REASONS = Object.freeze(['too_early', 'too_late', 'bad_moment']);
export const TIMING_TARGETS = Object.freeze(['push', 'task', 'card', 'proactive', 'brief']);
export const TIMING_WINDOW_DAYS = 60;
export const DUE_EXEMPT_MS = 2 * 3600e3;

export function bucketOfHour(hour) {
  const h = Number(hour);
  return TIMING_BUCKETS.find((b) => h >= b.from && h < b.to)?.name || null;
}

// 业务时区下的小时（时区口径同 businessDay.js；这里只取小时，传 zone 进来）
const HOUR_FMT = new Map();
export function hourIn(ms, zone = 'Asia/Shanghai') {
  if (!HOUR_FMT.has(zone)) {
    try { HOUR_FMT.set(zone, new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hour12: false })); } catch { HOUR_FMT.set(zone, null); }
  }
  const f = HOUR_FMT.get(zone) || HOUR_FMT.get('Asia/Shanghai') || new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false });
  return Number(f.format(new Date(ms))) % 24;
}

// 12-10 反馈学习层第二步（隐式口味）：他自己什么时候在用（发消息的时间）→ 哪些时段常在、哪些时段从来不在。
// 只在样本够时下结论（近 30 天 ≥7 个活跃日、≥30 条）；「从来不在」的时段才算 quiet，主动推送挪到他常在的下一个时段（到点提醒不受影响）。
export const ACTIVITY_WINDOW_DAYS = 30;
export function activityOf(times, { now = Date.now(), zone = 'Asia/Shanghai', windowDays = ACTIVITY_WINDOW_DAYS } = {}) {
  const since = now - windowDays * 86400e3;
  const buckets = Object.fromEntries(TIMING_BUCKETS.map((b) => [b.name, 0]));
  const days = new Set(); let events = 0;
  for (const t of Array.isArray(times) ? times : []) {
    const ms = typeof t === 'number' ? t : Date.parse(t);
    if (!Number.isFinite(ms) || ms < since || ms > now) continue;
    const b = bucketOfHour(hourIn(ms, zone)); if (!b) continue;
    buckets[b] += 1; events += 1; days.add(new Date(ms + 8 * 3600e3).toISOString().slice(0, 10));
  }
  const enough = days.size >= 7 && events >= 30;
  const quiet = enough ? TIMING_BUCKETS.map((b) => b.name).filter((n) => buckets[n] === 0) : [];
  const active = enough ? TIMING_BUCKETS.map((b) => b.name).filter((n) => buckets[n] >= Math.max(3, events * 0.15)) : [];
  return { days: days.size, events, buckets, quiet, active };
}

// 反馈 → 口径：每个时段合适/不合适几次、要避开哪些时段、提前量建议；activity（可选）= 隐式口味（他常在/从不在的时段）
export function timingProfileOf(items, { now = Date.now(), zone = 'Asia/Shanghai', windowDays = TIMING_WINDOW_DAYS, activity = null } = {}) {
  const since = now - windowDays * 86400e3;
  const buckets = Object.fromEntries(TIMING_BUCKETS.map((b) => [b.name, { well: 0, poor: 0 }]));
  let early = 0, late = 0, n = 0;
  for (const it of Array.isArray(items) ? items : []) {
    const at = Date.parse(it && (it.deliveredAt || it.at));
    if (!Number.isFinite(at) || at < since || !TIMING_VERDICTS.includes(it.verdict)) continue;
    const b = bucketOfHour(hourIn(at, zone));
    if (!b) continue;
    buckets[b][it.verdict] += 1; n += 1;
    if (it.verdict === 'poor' && it.reason === 'too_early') early += 1;
    if (it.verdict === 'poor' && it.reason === 'too_late') late += 1;
  }
  const avoid = TIMING_BUCKETS.map((b) => b.name).filter((name) => buckets[name].poor >= 2 && buckets[name].poor >= 2 * buckets[name].well);
  const leadShift = early - late >= 2 ? 'later' : late - early >= 2 ? 'earlier' : null;
  return { n, buckets, avoid, leadShift, ...(activity ? { quiet: (activity.quiet || []).filter((b) => !avoid.includes(b)), active: activity.active || [] } : {}) };
}

// 现在这个时段要不要先不推：到点/快到点的不挪；他嫌弃过的时段 → 挪到下一个没嫌弃过的时段
export function timingHold(task, { now = Date.now(), zone = 'Asia/Shanghai', profile = null } = {}) {
  const quiet = profile && Array.isArray(profile.quiet) ? profile.quiet : [];
  if (!profile || ((!Array.isArray(profile.avoid) || !profile.avoid.length) && !quiet.length)) return null;
  // 只认真有到点时间的（数字毫秒 / 非空可解析串）；dueAt:null（没有时间的信息卡/主动候选）不算到点——Number(null)=0 曾让它们全被豁免（交叉验证抓到）
  const raw = task && task.dueAt;
  const due = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() ? (Number.isFinite(Number(raw)) ? Number(raw) : Date.parse(raw)) : NaN);
  if (Number.isFinite(due) && due - now <= DUE_EXEMPT_MS) return null;
  const bucket = bucketOfHour(hourIn(now, zone));
  const avoid = Array.isArray(profile.avoid) ? profile.avoid : [];
  if (!bucket || (!avoid.includes(bucket) && !quiet.includes(bucket))) return null;
  const i = TIMING_BUCKETS.findIndex((b) => b.name === bucket);
  const order = [...TIMING_BUCKETS.slice(i + 1), ...TIMING_BUCKETS.slice(0, i)].filter((b) => !avoid.includes(b.name) && !quiet.includes(b.name) && b.name !== '深夜');
  const active = Array.isArray(profile.active) ? profile.active : [];
  const next = order.find((b) => active.includes(b.name)) || order[0];
  if (avoid.includes(bucket)) {
    return { hold: true, code: 'not_now', source: 'timing_feedback', bucket, nextBucket: next ? next.name : null,
      reason: '你说过' + bucket + '提醒不合适' + (next ? '，挪到' + next.name + '再给' : '，先不主动推') };
  }
  return { hold: true, code: 'not_now', source: 'timing_activity', bucket, nextBucket: next ? next.name : null,
    reason: bucket + '你一般不在' + (next ? '，挪到' + next.name + '（你常在的时候）再给' : '，先不主动推') };
}
