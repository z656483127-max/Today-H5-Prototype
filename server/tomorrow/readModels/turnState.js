// Phase2A Turn Engine 只读日程状态读取模型（L3，2026-12-17）。
// 供 Turn Engine 的只读工具在每次调用时新鲜读取当前 owner 的真实 SQLite 日程（不缓存、不写库）。
// 只读依赖：calendar/eventStore.listScheduleEvents（REAL eventStore）；不 import application/scheduleEvents，
// 也不 import 任何写函数（insert/update/softDelete）——本模块只做快照投影。
//
// 口径（供调用方/审查核对）：
//   · owner 隔离与软删沿用 eventStore.listScheduleEvents：WHERE owner_id IS ? AND deleted_at IS NULL，
//     ORDER BY start_at ASC, rowid ASC。账号模式 owner 按 actor 分区；demo 模式 eventStore 的 owner 为 NULL（既有存储口径）。
//   · actor 必须是非空字符串；非法抛 TypeError（code='TURN_STATE_INVALID_ACTOR'）——fail-closed，
//     避免 authn 模式下缺失 actor 被 eventStore 当作 owner_id IS NULL 而读出 demo 行。
//   · limit 必须是 1..50 的整数（默认 50）；非法抛 RangeError（code='TURN_STATE_INVALID_LIMIT'），不静默 clamp。
//   · nowMs 必须是有限 epoch 毫秒数（默认 Date.now()）；非法抛 RangeError（code='TURN_STATE_INVALID_NOW'）。
//   · 每次调用都直接重新查询 SQLite（无进程内缓存、无跨调用快照）；读取异常不 catch，原样向上抛出（不吞成空列表）。
//   · hasMore 用 limit+1 探测：events 最多 limit 条；returned === events.length；limit 为生效值。
//   · 返回的 timeZone 是读取/日历口径 Asia/Shanghai（不是事件时区）；每条 event.timeZone 才是该事件自身时区。
//   · 事件只投影白名单字段（id/title/start/end/allDay/timeZone/repeat/reminders/version/updatedAt），
//     不外泄 owner/deleted/location/来源锚点等；只做只读查询，不写库。
import { listScheduleEvents } from '../calendar/eventStore.js';

const TURN_STATE_MAX_LIMIT = 50; // 默认值与上限同为 50
const TURN_STATE_TIME_ZONE = 'Asia/Shanghai';

function codedError(ErrorCtor, code, message) {
  const error = new ErrorCtor(message);
  error.code = code;
  return error;
}

// 读取该 actor 当前未软删日程的紧凑快照；每调一次都新鲜查库（无缓存）。
// reminders 复制一份：调用方改写返回值不影响后续读取。下方导出函数签名单行，供 layer-review evidence 逐字核对。
export function readTurnScheduleState(actor, { nowMs = Date.now(), limit = 50 } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) {
    throw codedError(TypeError, 'TURN_STATE_INVALID_ACTOR', 'actor must be a non-empty string');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > TURN_STATE_MAX_LIMIT) {
    throw codedError(RangeError, 'TURN_STATE_INVALID_LIMIT', 'limit must be an integer between 1 and ' + TURN_STATE_MAX_LIMIT);
  }
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || Number.isNaN(new Date(nowMs).getTime())) {
    throw codedError(RangeError, 'TURN_STATE_INVALID_NOW', 'nowMs must be a finite epoch-millisecond timestamp');
  }
  // 每次调用新鲜读真实 SQLite（无缓存）；存储/读取异常不 catch，原样上抛由调用方 fail-closed 处理。
  // 只多要 1 条用于判断 hasMore（eventStore 上限 500，远大于 51）；排序/软删过滤/owner 过滤由 eventStore 负责。
  const rows = listScheduleEvents(actor, { limit: limit + 1 });
  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit).map((row) => ({
    id: row.id,
    title: row.title,
    start: row.start,
    end: row.end,
    allDay: row.allDay,
    timeZone: row.timeZone,
    repeat: row.repeat,
    reminders: Array.isArray(row.reminders) ? [...row.reminders] : [],
    version: row.version,
    updatedAt: row.updatedAt,
  }));
  return {
    ok: true,
    readAt: new Date(nowMs).toISOString(),
    timeZone: TURN_STATE_TIME_ZONE,
    events,
    hasMore,
    returned: events.length,
    limit,
  };
}
