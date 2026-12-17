// Phase 1 日历/提醒确定性执行内核（calendarKernel，2026-12-17，phase0-1-stability）。
// 位置：L4 执行/编排层（server/tomorrow/execution）——不直接碰 SQLite：校验/存储经 calendar/eventContract、
// calendar/timeContract、calendar/eventStore；幂等/重放/终态经 execution/operationLedger。零模型调用、零自然语言解析。
//
// 一次写操作的确定性流程（create / update / cancel）：
//   1) 信封校验：actor / operationId / idempotencyKey / now（缺失 → INVALID_INPUT；now 非法或超出 Date 范围 → NOW_INVALID；
//      timeZone 非法 → TIMEZONE_INVALID；均在写账本前拒绝）。now 的字符串形态同样只由 timeContract.resolveNowInstant 解析
//      （显式 timeZone、拒绝宿主 TZ 兜底；旧版 timeContract 无该导出时用 validateNewSchedule 解析路径兜底）。
//   2) requestHash = SHA-256(canonical {v, kind, actor, 目标 id / 原始 input|patch / expectedVersion / timeZone})。
//      只含「请求身份」：不含 now / pendingTtlMs / deps；对象键序无关；原始参数任何不同（包括显式写默认值）视为不同请求。
//   3) beginOperation：新请求 → pending；同 key 同 hash 同 op 同 kind → replay（直接返回原结果，不再校验/不再写）。
//      · replay 记录为 pending 时按 updatedAt 做 TTL（PENDING_TTL_MS=30s，可用 input.pendingTtlMs 覆盖）收敛：
//        未过期 → OPERATION_PENDING(409, retryable:true)；已过期 → completeOperation(unknown, error.code='OPERATION_EXPIRED')
//        并返回 OPERATION_UNKNOWN(409, retryable:false)，绝不重新执行写入。
//        complete 返回非 ok（如并发下已被落成 succeeded/failed 的 terminal_conflict）时先重读账本，按真实终态重放/返回，
//        避免把已成功/已失败误报成 UNKNOWN。
//   4) 校验与写入（仅在 started 后执行）——时间裁决严格以 timeContract 为先：
//        a) reminders 形状/上限/去重：kernel `sanitizeReminders`（0..10080、最多 5 条、{minutesBefore}→数字、幂等去重升序，
//           错误码与 timeContract 对齐：REMINDER_TOO_MANY / REMINDER_OUT_OF_RANGE / REMINDER_INVALID），再交 timeContract 复核；
//        b) timeContract.validateNewSchedule / validateSchedulePatch 直接吃【原始】start/end/allDay/reminders/now/timeZone：
//           非法日历日期（2027-02-30）、斜杠等非契约格式、宿主时区歧义一律由它裁决；落库 start/end/allDay/reminders
//           完全采用它返回的 startIso/endIso/allDay/reminders/startMs（America/New_York 等非默认时区的 naive/date-only/allDay/now 一致）。
//           start 必须严格晚于 now：start <= now（含 start === now）→ TIME_IN_PAST（timeContract 最终裁决；内核另有兜底）。
//           提醒 fireAt = startMs - minutesBefore*60000 必须严格 > now，否则 REMINDER_FIRE_TIME_PAST；因 start<=now 已先被
//           TIME_IN_PAST 拒绝，过期/等于 now 的 start 无论是否带提醒都不会进入写入。
//        c) fireAt 校验（B1）：create 对最终全部 reminders 校验；update 仅当 patch 触及 start/startAt/reminders/allDay 时，
//           按合并后的最终 startMs/reminders 校验；fireAt <= now → REMINDER_FIRE_TIME_PAST（400，不写库）。
//        d) eventContract 只负责非时间字段（title/location/repeat/未知字段/空 patch）：喂给它的 start/end/allDay/reminders
//           已是 timeContract 归一后的 ISO Z/布尔/升序数字数组，它不再有机会滚动日期或按宿主 TZ 重解析原始时间。
//        e) update/cancel 先 getScheduleEvent（owner 限定，active）→ NOT_FOUND；再写前比对 expectedVersion → VERSION_CONFLICT；
//        f) → eventStore（insert/update/softDelete，带 expectedVersion 原子 CAS）
//        g) → 写后只读回读 scheduleEventState（cancel 另读 getScheduleEvent 必须为 null）：核对 state/version/目标字段。
//   5) completeOperation：成功 succeeded（result=完整成功响应，供重放原样返回）；
//        确定性失败（校验/404/409）→ failed（result=失败响应，error={code,message}）；
//        写入抛错 / 写后回读抛错或与意图不一致 / 账本未能记录成功 → unknown（终态，不自动重试）。
//   6) 任何分支都不向调用方抛异常；所有返回为普通对象。
//
// 返回形状（固定）：
//   单条写操作成功：{ ok:true, status:'succeeded', receipt, event?, replay:boolean }
//     · receipt = { operationId, action:'create'|'update'|'cancel', entityId, version, state:'succeeded', at, ... }
//     · create/update 带 event（写后回读的权威 eventView，含 version）；cancel 不返回 event（回执含 deletedAt）。
//   单条写操作失败：{ ok:false, code, message, status, retryable }（恰好这 5 个键）
//     · 校验失败（含 timeContract 的 TIME_MISSING/TIME_IN_PAST/ALL_DAY_REMINDER_BEFORE_DAY_START 等）：status 400, retryable:false
//     · IDEMPOTENCY_CONFLICT 409 / OPERATION_CONFLICT 409 / VERSION_CONFLICT 409 / NOT_FOUND 404：retryable:false
//     · OPERATION_UNKNOWN：status 409, retryable:false —— 选 409 而非 202：202 暗示「已受理、稍后可重试/轮询会推进」，
//       但 unknown 是账本终态（不自动重试、不重放写）；409 表达「当前状态冲突，需对账/人工介入」，retryable:false 明示
//       同 key 再调不会重新执行（只返回原 unknown）。202 只适合可继续轮询的进行中操作（本实现进行中返回 OPERATION_PENDING 409）。
//     · OPERATION_PENDING 409, retryable:true（上次 pending 未收尾；同 key 重试只查询、不重复写）
//     · STORAGE_ERROR/STORAGE_BUSY 503, retryable:true（仅账本在写入前不可用；此时尚无副作用）
//   账本已有记录的重放：成功记录 → 原成功响应 + replay:true；失败记录 → 原失败响应；unknown → OPERATION_UNKNOWN；
//     pending → TTL 内 OPERATION_PENDING / 超时收敛 unknown；cancelled → OPERATION_CANCELLED。
//     重放不再做时间校验（原结果冻结：start 已过期也照原样重放原成功/原失败）。
//   读操作：{ ok:true, status:'ok', event } / { ok:true, status:'ok', items, total }；失败同固定 5 键形状（NOT_FOUND 404 / STORAGE_ERROR 503）。
//   findCalendarTargets 额外带 truncated：扫描 store 上限 500 行达到上限即 true（可能还有更多候选，调用方需缩小查询）。
//   getCalendarOperation：{ ok:true, status:<ledger status>, operationId, receipt, result, record }；无记录/非本 owner → NOT_FOUND 404。
//     · 读到 pending 且 updatedAt 已超过 TTL（now 默认 Date.now()，可传 input.now / deps.now）：与写路径同样收敛为 unknown
//       （completeOperation unknown + error.code='OPERATION_EXPIRED'，再读回最新记录；返回 status:'unknown'）。
//     · 显式传入的 input.now / input.timeZone 非法时返回 400 NOW_INVALID / TIMEZONE_INVALID，绝不静默回落 Date.now() 触发收敛。
//   executeCalendarActions（批量）：每项独立 operationId/idempotencyKey、独立账本记录、独立回执；前项成功不回滚。
//     · 全部成功：{ ok:true, status:'succeeded', receipt(聚合), items:[逐项结果], replay }
//     · 部分成功（无未知项）：{ ok:false, status:'partial', code:'PARTIAL_FAILURE', message, retryable:false, receipt, items, replay }
//     · 全部已知失败：{ ok:false, status:'failed', code:'BATCH_FAILED', message, retryable:false, receipt, items, replay }
//     · 含未知/未定项：{ ok:false, status:'unknown', code:'OPERATION_UNKNOWN', message, retryable:false, receipt, items, replay }
//       （聚合结论看 status / receipt.state；只有 succeeded 才代表全部成功；partial 时 receipt.partial=true）
//     · 批级信封错误（actor 缺失 / actions 非数组 / 批级 now 非法）：严格固定 5 键失败形状，不执行任何项。
//     · 批级操作键：顶层 operationId / idempotencyKey 可单独或同时提供；每项自带键优先。派生规则（index 从 0 起）：
//         operationId = 项.operationId || (顶层 operationId ? `${顶层operationId}#${index}` :
//                       (顶层 idempotencyKey ? `op-${sha256(actor + '\0' + 顶层idempotencyKey).slice(0,32)}#${index}` : null))
//         idempotencyKey = 项.idempotencyKey || (顶层 idempotencyKey ? `${顶层idempotencyKey}#${index}` :
//                       (operationId ? `${operationId}#key` : null))
//       只传顶层 idempotencyKey 时派生带 actor 指纹的独立 operationId（operationId 是全局 PK：不同 owner 同 key 必不同，
//       互不冲突、不能互相预占位；同 owner 同 key 确定性一致可重放）；itemKey 仍是 owner 级 UNIQUE（`${key}#${index}`，跨 owner 可相同）。
//       只传顶层 operationId 时键为 `${opId}#${index}#key`（显式 operationId 由调用方保证全局唯一）。
//       两者都没有且项也未自带 → 该项 INVALID_INPUT（不写账本）。
//
// 依赖注入（仅测试/对账用）：所有导出函数接受可选第二参数 deps（或入参里的 deps 字段），可覆盖
//   { ledger:{beginOperation,completeOperation,getOperation,findOperationByIdempotency},
//     store:{getScheduleEvent,listScheduleEvents,insertScheduleEvent,updateScheduleEvent,softDeleteScheduleEvent,scheduleEventState},
//     now:()=>number }
//   或顶层直接给同名函数（如 { insertScheduleEvent }）。生产默认使用真实 operationLedger / eventStore。
//   deps 不进入 requestHash；重放路径不会触碰 store。
import { createHash } from 'node:crypto';
import {
  beginOperation as ledgerBeginOperation,
  completeOperation as ledgerCompleteOperation,
  getOperation as ledgerGetOperation,
  findOperationByIdempotency as ledgerFindOperation,
} from './operationLedger.js';
import {
  getScheduleEvent,
  listScheduleEvents,
  insertScheduleEvent,
  updateScheduleEvent,
  softDeleteScheduleEvent,
  scheduleEventState,
} from '../calendar/eventStore.js';
import {
  normalizeEventInput,
  normalizeEventPatch,
} from '../calendar/eventContract.js';
import * as timeContract from '../calendar/timeContract.js';

const { DEFAULT_TIME_ZONE } = timeContract;

export const CALENDAR_KERNEL_VERSION = 1;

// pending 记录超过 TTL 未收尾 → 收敛为 unknown（OPERATION_EXPIRED）；可用 input.pendingTtlMs 覆盖（须为 >=0 的有限数）。
export const PENDING_TTL_MS = 30_000;

// 内核错误码（timeContract 的 code 原样透传，不在此表内）。
export const ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_EXPECTED_VERSION: 'INVALID_EXPECTED_VERSION',
  PATCH_INVALID: 'PATCH_INVALID',
  NOW_INVALID: 'NOW_INVALID',
  NOT_FOUND: 'NOT_FOUND',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  OPERATION_CONFLICT: 'OPERATION_CONFLICT',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  OPERATION_UNKNOWN: 'OPERATION_UNKNOWN',
  OPERATION_PENDING: 'OPERATION_PENDING',
  OPERATION_EXPIRED: 'OPERATION_EXPIRED',
  OPERATION_CANCELLED: 'OPERATION_CANCELLED',
  STORAGE_ERROR: 'STORAGE_ERROR',
  STORAGE_BUSY: 'STORAGE_BUSY',
  PARTIAL_FAILURE: 'PARTIAL_FAILURE',
  BATCH_FAILED: 'BATCH_FAILED',
});

export const CALENDAR_ACTIONS = Object.freeze({ CREATE: 'create', UPDATE: 'update', CANCEL: 'cancel' });

// 账本 kind（与动作一一对应）。
export const CALENDAR_OPERATION_KINDS = Object.freeze({
  create: 'calendar.create',
  update: 'calendar.update',
  cancel: 'calendar.cancel',
});

const KINDS = CALENDAR_OPERATION_KINDS;
const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 500;
const TARGET_SCAN_LIMIT = 500;
// Date 可表示范围（±8.64e15 ms）；超出即 NOW_INVALID，绝不把 RangeError 冒成 UNKNOWN。
const MAX_DATE_MS = 8_640_000_000_000_000;
// 仅用于让 timeContract 解析一个原始 now 字符串时充当「足够早」的 now（所有合法年份都晚于它）。
const MIN_NOW_MS = -9_000_000_000_000_000;
// timeContract 的 reminder 错误码常量（若已登记则复用其常量；未登记时用同名字符串，保持单一 code）。
const REMINDER_FIRE_TIME_PAST = (timeContract.errorCode && timeContract.errorCode.REMINDER_FIRE_TIME_PAST) || 'REMINDER_FIRE_TIME_PAST';
const REMINDER_TOO_MANY = (timeContract.errorCode && timeContract.errorCode.REMINDER_TOO_MANY) || 'REMINDER_TOO_MANY';
const REMINDER_OUT_OF_RANGE = (timeContract.errorCode && timeContract.errorCode.REMINDER_OUT_OF_RANGE) || 'REMINDER_OUT_OF_RANGE';

// 最终可落库/可回读比对的字段（startMs/endMs 只是 eventContract 的中间量，不进 eventStore）。
const STORED_FIELDS = Object.freeze(['title', 'start', 'end', 'allDay', 'location', 'repeat', 'reminders']);

const DEFAULT_LEDGER = Object.freeze({
  beginOperation: ledgerBeginOperation,
  completeOperation: ledgerCompleteOperation,
  getOperation: ledgerGetOperation,
  findOperationByIdempotency: ledgerFindOperation,
});

const DEFAULT_STORE = Object.freeze({
  getScheduleEvent,
  listScheduleEvents,
  insertScheduleEvent,
  updateScheduleEvent,
  softDeleteScheduleEvent,
  scheduleEventState,
});

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function errText(value) {
  if (value === undefined || value === null) return 'unknown';
  if (typeof value === 'string') return value.slice(0, 300);
  if (value instanceof Error) return String(value.message || value.name || 'error').slice(0, 300);
  try { return String(value).slice(0, 300); } catch { return 'unknown'; }
}

// 失败返回的固定形状：恰好 {ok:false, code, message, status, retryable}。
function failure(code, message, status, retryable = false) {
  return {
    ok: false,
    code,
    message: String(message === undefined || message === null || message === '' ? String(code) : message),
    status: Number.isInteger(status) ? status : statusForCode(code),
    retryable: retryable === true,
  };
}

function statusForCode(code) {
  switch (code) {
    case 'NOT_FOUND': return 404;
    case 'IDEMPOTENCY_CONFLICT':
    case 'OPERATION_CONFLICT':
    case 'VERSION_CONFLICT':
    case 'OPERATION_UNKNOWN':
    case 'OPERATION_PENDING':
    case 'OPERATION_CANCELLED': return 409;
    case 'STORAGE_ERROR':
    case 'STORAGE_BUSY': return 503;
    default: return 400;
  }
}

// 依赖解析：默认真实 ledger/eventStore；deps 可嵌套（{ledger,store,now}）或顶层直接给同名函数。
function resolveDeps(input, override) {
  const raw = isPlainObject(override)
    ? override
    : (isPlainObject(input) && isPlainObject(input.deps) ? input.deps : {});
  const ledger = { ...DEFAULT_LEDGER };
  const store = { ...DEFAULT_STORE };
  for (const key of Object.keys(DEFAULT_LEDGER)) {
    if (typeof raw[key] === 'function') ledger[key] = raw[key];
  }
  for (const key of Object.keys(DEFAULT_STORE)) {
    if (typeof raw[key] === 'function') store[key] = raw[key];
  }
  if (isPlainObject(raw.ledger)) {
    for (const key of Object.keys(DEFAULT_LEDGER)) {
      if (typeof raw.ledger[key] === 'function') ledger[key] = raw.ledger[key];
    }
  }
  if (isPlainObject(raw.store)) {
    for (const key of Object.keys(DEFAULT_STORE)) {
      if (typeof raw.store[key] === 'function') store[key] = raw.store[key];
    }
  }
  return { ledger, store, now: typeof raw.now === 'function' ? raw.now : null };
}

// 请求指纹用的 canonical JSON：对象键排序、数组保序、undefined/函数/symbol 省略、Date → ISO；
// 数字非有限值按 null（不会与合法值混淆：合法请求字段均不含 NaN/Infinity 语义）。环引用由外层 try/catch 捕获。
function canonical(value) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonical(item)));
  if (type === 'object') {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
      out[key] = canonical(item);
    }
    return out;
  }
  return null;
}

// 稳定 requestHash（SHA-256 hex，64 字符）。只用显式请求字段，不含 now / deps。
function requestHashOf(payload) {
  try {
    const text = JSON.stringify(canonical(payload));
    if (typeof text !== 'string') return { ok: false };
    return { ok: true, hash: createHash('sha256').update(text).digest('hex') };
  } catch {
    return { ok: false };
  }
}

function hashTimeZone(timeZone) {
  if (timeZone === undefined || timeZone === null) return DEFAULT_TIME_ZONE;
  if (typeof timeZone === 'string') return timeZone.trim() || DEFAULT_TIME_ZONE;
  return timeZone;
}

// B4：只传顶层 idempotencyKey 时，派生 item operationId 必须混入 actor。
// operationId 是账本全局主键：若只用 key 派生（op-<key>#i），不同 owner 用同一顶层 key 会撞主键——第二个 owner 被
// OPERATION_CONFLICT 拒绝，且先到者可用失败记录占位阻塞他人。这里取 sha256(actor + '\0' + key).slice(0,32) 作为
// owner+key 的稳定指纹：同 owner 同 key 确定性一致（整批可重放），不同 owner 必不同（互不冲突、无法预占位）。
// itemKey 仍为 owner 级 UNIQUE（`${key}#${index}`，不同 owner 可相同）。
function actorScopedBatchOperationPrefix(actor, batchKeyPrefix) {
  const digest = createHash('sha256').update(String(actor) + '\u0000' + String(batchKeyPrefix)).digest('hex').slice(0, 32);
  return 'op-' + digest;
}

function inDateRange(ms) {
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_DATE_MS;
}

// now 的严格归一（B2）：字符串形态只交给 timeContract 解析（显式 timeZone；拒绝非法日历日/斜杠等非契约格式/宿主 TZ 兜底）；
// 数字 / Date 做 Date 可表示范围检查（超出 → NOW_INVALID，而不是让 toISOString() 抛 RangeError 变成 UNKNOWN）。
// 返回 {ok:true, ms, iso} 或 {ok:false, message}。账本、eventStore 的 created_at/updated_at、回执 at 共用同一时刻。
// 优先调用 timeContract.resolveNowInstant（time-dev 新增的精确助手；接受有限毫秒数/Date/时间字符串/省略）；
// 若该导出尚不存在（旧版 timeContract），退化为用 validateNewSchedule 的解析路径提取 now 的毫秒值
// （start=rawNow、now=足够早的 MIN_NOW_MS；startMs/startIso 即 timeContract 对 rawNow 的裁决结果）。
function resolveNowStrict(rawNow, timeZone, deps) {
  let raw = rawNow !== undefined ? rawNow : (deps && deps.now ? deps.now() : undefined);
  if (typeof timeContract.resolveNowInstant === 'function') {
    const resolved = timeContract.resolveNowInstant(raw, { timeZone });
    if (resolved && resolved.ok === true && inDateRange(resolved.ms) && typeof resolved.iso === 'string') {
      return { ok: true, ms: resolved.ms, iso: resolved.iso };
    }
    // 保留 timeContract 的错误码（NOW_INVALID / TIMEZONE_INVALID）：timeZone 非法优先报 TIMEZONE_INVALID。
    return {
      ok: false,
      code: (resolved && resolved.code) || 'NOW_INVALID',
      message: (resolved && resolved.message) || 'now 不是合法时间（按 timeContract 裁决）',
    };
  }
  if (raw === undefined || raw === null) raw = Date.now();
  if (raw instanceof Date) {
    const ms = raw.getTime();
    if (!inDateRange(ms)) return { ok: false, code: 'NOW_INVALID', message: 'now 不是合法 Date（超出可表示范围）' };
    return { ok: true, ms, iso: new Date(ms).toISOString() };
  }
  if (typeof raw === 'number') {
    if (!inDateRange(raw)) return { ok: false, code: 'NOW_INVALID', message: 'now 必须是可表示范围内的有限毫秒时间戳（±8.64e15）' };
    return { ok: true, ms: raw, iso: new Date(raw).toISOString() };
  }
  if (typeof raw === 'string') {
    const parsed = timeContract.validateNewSchedule({ start: raw, now: MIN_NOW_MS, timeZone });
    if (!parsed.ok || !parsed.startIso || !Number.isFinite(parsed.startMs)) {
      return { ok: false, code: 'NOW_INVALID', message: 'now 不是合法时间（按 timeContract 格式与 timeZone 裁决）：' + JSON.stringify(raw).slice(0, 120) };
    }
    return { ok: true, ms: parsed.startMs, iso: parsed.startIso };
  }
  return { ok: false, code: 'NOW_INVALID', message: 'now 必须是毫秒时间戳、Date 或合法时间字符串' };
}

// pending TTL 覆盖：缺省/非法 → PENDING_TTL_MS；仅用于收敛 pending 记录，不进入 requestHash。
function resolvePendingTtl(input) {
  if (isPlainObject(input) && input.pendingTtlMs !== undefined && input.pendingTtlMs !== null) {
    const value = Number(input.pendingTtlMs);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return PENDING_TTL_MS;
}

// pending 是否已超过 TTL：按账本 updatedAt 判定（更新时间无法解析视为无法证明存活 → 已过期）。
function pendingAgeExpired(record, nowMs, ttlMs) {
  const updatedMs = Date.parse(record && record.updatedAt);
  if (!Number.isFinite(updatedMs)) return true;
  return nowMs - updatedMs > ttlMs;
}

function pendingExpiredMessage(ttlMs) {
  return '操作记录 pending 超过 TTL（' + ttlMs + 'ms）未收尾，已收敛为 unknown（OPERATION_EXPIRED）；不自动重试，请对账后再决定';
}

// reminders 错误信息 → timeContract 新错误码（供 eventContract 旧消息兜底映射；正常路径的错误码来自本函数/timeContract）。
function reminderErrorCode(message) {
  const text = String(message || '');
  if (text.includes('最多') && /5\s*条/.test(text)) return REMINDER_TOO_MANY;
  if (text.includes('10080')) return REMINDER_OUT_OF_RANGE;
  return 'REMINDER_INVALID';
}

// reminders 形状/上限/去重归一（对齐 timeContract：0..10080、最多 5 条、去重升序；兼容旧 {minutesBefore}/{minutes} 对象）。
// 判定顺序与 timeContract.validateReminderOffsets 一致：非数组 → REMINDER_INVALID；原始 length>5 → REMINDER_TOO_MANY；
// 逐项：非 number / 非安全整数 → REMINDER_INVALID；整数 <0 或 >10080 → REMINDER_OUT_OF_RANGE；重复值按契约「幂等不重复」去重。
// 映射为数字数组并去重升序后，再交 timeContract.validateReminderOffsets 做最终裁决（若其已提供新码/上限则以其结果为准）。
// 返回 {ok:true, reminders:[...]} | {ok:false, code, message}。
function sanitizeReminders(rawReminders) {
  if (rawReminders === undefined || rawReminders === null) return { ok: true, reminders: [] };
  if (!Array.isArray(rawReminders)) {
    return { ok: false, code: 'REMINDER_INVALID', message: 'reminders 必须是数组（提前 N 分钟）' };
  }
  const mapped = rawReminders.map((item) => {
    if (typeof item === 'number') return item;
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      if (item.minutesBefore !== undefined) return item.minutesBefore;
      if (item.minutes !== undefined) return item.minutes;
    }
    return item;
  });
  if (mapped.length > 5) {
    return { ok: false, code: REMINDER_TOO_MANY, message: 'reminders 最多 5 条：收到 ' + mapped.length + ' 条' };
  }
  if (typeof timeContract.validateReminderOffsets === 'function') {
    // 先不排序/不去重地交给 timeContract？重复值按产品口径幂等去重（t3-dedup），故先经 Set 去重（保持原判定顺序：
    // 非整数/越界在去重前逐项判定，避免 [10081,10081] 被去重后漏报 OUT_OF_RANGE）。
    for (const item of mapped) {
      if (typeof item !== 'number' || !Number.isSafeInteger(item)) {
        return { ok: false, code: 'REMINDER_INVALID', message: '提醒分钟数必须是整数：' + String(item) };
      }
      if (item < 0 || item > 10080) {
        return { ok: false, code: REMINDER_OUT_OF_RANGE, message: '提醒分钟数必须在 0–10080 之间：' + item };
      }
    }
    const unique = [...new Set(mapped)].sort((a, b) => a - b);
    const checked = timeContract.validateReminderOffsets({ reminders: unique });
    if (!checked || checked.ok !== true) {
      return { ok: false, code: (checked && checked.code) || 'REMINDER_INVALID', message: (checked && checked.message) || 'reminders 非法' };
    }
    return { ok: true, reminders: checked.reminders };
  }
  const unique = [...new Set(mapped)].sort((a, b) => a - b);
  return { ok: true, reminders: unique };
}

// B1：过去 fireAt 校验（兜底 + 二次确认）。输入为 timeContract 已裁决的最终 startMs/reminders 与 kernel 已裁决的 nowMs；
// 每个 fireAt = startMs - minutesBefore*60000 必须 > nowMs（等于 now 也算已过，拒绝）。
// 新版 timeContract 已把此检查内嵌进 validateNewSchedule / validateSchedulePatch（到达这里时已通过），
// 且导出 validateReminderFireTimes 助手 —— 有该助手时直接由它裁决（timeContract 唯一时间裁决）；
// 若 timeContract 未导出该助手，则用同公式兜底，保证 B1 在任何版本下都成立（当前 timeContract 已导出，走助手）。
function checkReminderFireTimes({ startMs, reminders, nowMs }) {
  if (!Array.isArray(reminders) || reminders.length === 0) return { ok: true };
  if (typeof timeContract.validateReminderFireTimes === 'function') {
    const checked = timeContract.validateReminderFireTimes({ startMs, reminders, now: nowMs });
    if (checked && checked.ok === true) return { ok: true };
    return {
      ok: false,
      code: (checked && checked.code) || REMINDER_FIRE_TIME_PAST,
      message: (checked && checked.message) || ('提醒触发时刻已过（fireAt <= now=' + new Date(nowMs).toISOString() + '）；请改开始时间或改提前量'),
    };
  }
  let earliest = null;
  for (const minutesBefore of reminders) {
    const fireAt = startMs - minutesBefore * 60000;
    if (fireAt <= nowMs) {
      if (earliest === null || fireAt < earliest.fireAt) earliest = { fireAt, minutesBefore };
    }
  }
  if (earliest === null) return { ok: true };
  return {
    ok: false,
    code: REMINDER_FIRE_TIME_PAST,
    message: '提醒触发时刻已过：fireAt=' + new Date(earliest.fireAt).toISOString() + ' <= now=' + new Date(nowMs).toISOString()
      + '（提前 ' + earliest.minutesBefore + ' 分钟）；请改开始时间或改提前量',
  };
}

// eventContract 的错误信息 → 与 timeContract 对齐的稳定错误码。
// 注意：正常路径下 timeContract 才是最终裁决（validateNewSchedule/validateSchedulePatch 返回自己的 code）；
// 这里只覆盖 eventContract 对非时间字段的拒绝（title/location/repeat/未知字段/空 patch）；
// reminders 的旧消息也按 timeContract 新码对齐（TOO_MANY / OUT_OF_RANGE / INVALID）。
function normalizeErrorToCode(message) {
  const text = String(message || '');
  if (text === 'start 必填') return 'TIME_MISSING';
  if (text.startsWith('start')) return /必填/.test(text) ? 'TIME_MISSING' : 'TIME_INVALID';
  if (text === 'end 不得早于 start') return 'END_BEFORE_START';
  if (text.startsWith('end')) return 'TIME_INVALID';
  if (text.startsWith('allDay')) return 'ALL_DAY_INVALID';
  if (text.startsWith('reminders') || text.startsWith('提醒')) return reminderErrorCode(text);
  if (text === '没有要更新的字段') return 'PATCH_INVALID';
  return 'INVALID_INPUT';
}

function sameFieldValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  }
  return a === b;
}

// 回读核对：expected 里出现的字段必须与回读 eventView 完全一致；返回首个不一致字段名或 null。
function mismatchField(event, expected, fields = STORED_FIELDS) {
  for (const field of fields) {
    if (expected[field] === undefined) continue;
    if (!sameFieldValue(event[field], expected[field])) return field;
  }
  return null;
}

function eventVersionOf(event) {
  const version = Number(event && event.version);
  return Number.isSafeInteger(version) && version >= 1 ? version : 1;
}

// ---------------------------------------------------------------------------
// 账本衔接（begin / 重放 / 终态落账）
// ---------------------------------------------------------------------------

function beginWrite({ actor, operationId, idempotencyKey, kind, requestHash, nowIso, nowMs, ttlMs, deps }) {
  let begun;
  try {
    begun = deps.ledger.beginOperation({ actor, operationId, idempotencyKey, kind, requestHash, now: nowIso });
  } catch (error) {
    return { done: true, result: failure('STORAGE_ERROR', '账本写入失败：' + errText(error), 503, true) };
  }
  if (!isPlainObject(begun) || begun.ok !== true) {
    const code = begun && begun.code;
    if (code === 'idempotency_conflict') {
      return { done: true, result: failure('IDEMPOTENCY_CONFLICT', '同一幂等键已用于不同参数/不同操作，拒绝执行', 409, false) };
    }
    if (code === 'operation_conflict') {
      return { done: true, result: failure('OPERATION_CONFLICT', '同一 operationId 已用于不同幂等键/不同动作/不同账号，拒绝执行', 409, false) };
    }
    if (code === 'storage_busy') {
      return { done: true, result: failure('STORAGE_BUSY', '账本繁忙，本次未执行任何写入，请稍后重试', 503, true) };
    }
    return { done: true, result: failure('STORAGE_ERROR', '账本不可用，本次未执行任何写入：' + errText(begun && begun.message), 503, true) };
  }
  if (begun.status === 'replay') {
    const record = begun.record;
    if (isPlainObject(record) && record.status === 'pending') {
      return { done: true, result: replayPendingRecord({ record, actor, operationId, nowMs, nowIso, ttlMs, deps }) };
    }
    return { done: true, result: replayFromRecord(record) };
  }
  if (begun.status !== 'started') {
    return { done: true, result: failure('STORAGE_ERROR', '账本返回未知状态，本次未执行任何写入', 503, true) };
  }
  return { done: false };
}

// B3：重放遇到的 pending 记录按 updatedAt + TTL 收敛。
//   · 未过期 → OPERATION_PENDING(409, retryable:true)（只读，不重写、不执行）；
//   · 已过期 → completeOperation(unknown, error.code='OPERATION_EXPIRED') → OPERATION_UNKNOWN(409, retryable:false)。
//     · complete 返回 ok：按 unknown 返回；
//     · complete 返回非 ok（并发下已被其他执行者落成 succeeded/failed，terminal_conflict；或账本暂时不可用）→ 重读记录：
//       已是终态（succeeded/failed/unknown）则按真实记录重放（避免把已成功/已失败误报 UNKNOWN）；仍 pending/读不到 →
//       保守返回 OPERATION_UNKNOWN，绝不重新执行；下一次调用会再次尝试收敛。
function replayPendingRecord({ record, actor, operationId, nowMs, nowIso, ttlMs, deps }) {
  const ttl = Number.isFinite(ttlMs) ? ttlMs : PENDING_TTL_MS;
  if (!pendingAgeExpired(record, nowMs, ttl)) {
    return failure('OPERATION_PENDING', '操作仍在进行或上次执行中断未收尾（未超过 TTL ' + ttl + 'ms）；未重复执行，请稍后查询对账', 409, true);
  }
  const message = pendingExpiredMessage(ttl);
  let completed = null;
  try {
    completed = deps.ledger.completeOperation({
      actor,
      operationId,
      status: 'unknown',
      result: { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' },
      error: { code: 'OPERATION_EXPIRED', message },
      now: nowIso,
    });
  } catch { completed = null; }
  if (isPlainObject(completed) && completed.ok === true) {
    // 正常收敛：记录已是 unknown（返回其 errorMessage）。防御：若账本返回了其他终态，按其真实记录重放。
    if (isPlainObject(completed.record) && completed.record.status !== 'unknown' && completed.record.status !== 'pending') {
      return replayFromRecord(completed.record);
    }
    return failure('OPERATION_UNKNOWN', (isPlainObject(completed.record) && completed.record.errorMessage) || message, 409, false);
  }
  // complete 非 ok：先看 complete 带回的最新记录；若仍 pending/缺失，再只读重读一次账本。
  let latest = isPlainObject(completed) && isPlainObject(completed.record) ? completed.record : null;
  if (!isPlainObject(latest) || latest.status === 'pending') {
    try { latest = deps.ledger.getOperation(actor, operationId); } catch { latest = null; }
  }
  if (isPlainObject(latest) && latest.status !== 'pending') {
    if (latest.status === 'unknown') {
      return failure('OPERATION_UNKNOWN', latest.errorMessage || message, 409, false);
    }
    return replayFromRecord(latest);
  }
  // 仍 pending / 读不到：账本写失败，按已过期 unknown 返回；不重新执行，下次调用再尝试收敛。
  return failure('OPERATION_UNKNOWN', message, 409, false);
}

// 账本已有记录 → 返回原结果（不重新校验、不触碰 store、不重复写）。
function replayFromRecord(record) {
  if (!isPlainObject(record)) {
    return failure('OPERATION_UNKNOWN', '账本记录不可读，按未知处理，不自动重试', 409, false);
  }
  const status = record.status;
  const stored = record.result;
  if (status === 'succeeded') {
    if (isPlainObject(stored) && stored.ok === true && isPlainObject(stored.receipt)) {
      return { ...stored, replay: true };
    }
    return failure('OPERATION_UNKNOWN', '账本记录为 succeeded 但缺少可重放的成功结果，按未知处理', 409, false);
  }
  if (status === 'failed') {
    if (isPlainObject(stored) && stored.ok === false && typeof stored.code === 'string'
      && typeof stored.status === 'number' && typeof stored.retryable === 'boolean') {
      return { ...stored };
    }
    const code = typeof record.errorCode === 'string' && record.errorCode ? record.errorCode : 'OPERATION_FAILED';
    return failure(code, record.errorMessage || '操作失败（历史失败记录重放）', statusForCode(code), false);
  }
  if (status === 'unknown') {
    return failure('OPERATION_UNKNOWN', record.errorMessage || '操作结果未知（账本终态 unknown），未自动重试；请对账后再决定', 409, false);
  }
  if (status === 'pending') {
    return failure('OPERATION_PENDING', '操作仍在进行或上次执行中断未收尾；未重复执行，请稍后用 getCalendarOperation 查询对账', 409, true);
  }
  if (status === 'cancelled') {
    return failure('OPERATION_CANCELLED', '操作已取消，不会执行', 409, false);
  }
  return failure('OPERATION_UNKNOWN', '账本记录状态未知：' + String(status), 409, false);
}

// 成功落账：返回原 payload；若账本无法记录成功终态 → 尽力标 unknown，按 UNKNOWN 返回（禁止重试再写一次）。
function completeSucceeded({ actor, operationId, payload, nowIso, deps }) {
  let completed;
  try {
    completed = deps.ledger.completeOperation({ actor, operationId, status: 'succeeded', result: payload, now: nowIso });
  } catch (error) {
    completed = { ok: false, code: 'exception', message: errText(error) };
  }
  if (isPlainObject(completed) && completed.ok === true) return payload;
  try {
    deps.ledger.completeOperation({
      actor,
      operationId,
      status: 'unknown',
      result: { ok: false, code: 'OPERATION_UNKNOWN', cause: 'LEDGER_COMPLETE_FAILED' },
      error: { code: 'OPERATION_UNKNOWN', message: '账本未能记录成功终态：' + errText(completed && completed.message) },
      now: nowIso,
    });
  } catch { /* 账本不可用：记录停在 pending；同 key 重试只返回 pending，不会重复写 */ }
  return failure('OPERATION_UNKNOWN', '业务写入已回读，但账本未能记录成功终态；按未知处理，不自动重试，请用 getCalendarOperation 对账', 409, false);
}

// 确定性失败落账（校验 / NOT_FOUND / VERSION_CONFLICT 等，确认无副作用）。
function completeFailed({ actor, operationId, failurePayload, nowIso, deps }) {
  try {
    deps.ledger.completeOperation({
      actor,
      operationId,
      status: 'failed',
      result: failurePayload,
      error: { code: failurePayload.code, message: failurePayload.message },
      now: nowIso,
    });
  } catch { /* 账本不可用：仍把本次确定性失败返回；记录可能停在 pending，同 key 重试不会重复写 */ }
  return failurePayload;
}

// 结果未知（写入抛错 / 回读失败或不一致 / 账本异常）：账本标 unknown 终态，返回 OPERATION_UNKNOWN(409, retryable:false)。
function completeUnknown({ actor, operationId, causeCode, message, nowIso, deps }) {
  const text = String(message || '操作结果未知').slice(0, 500);
  try {
    deps.ledger.completeOperation({
      actor,
      operationId,
      status: 'unknown',
      result: { ok: false, code: 'OPERATION_UNKNOWN', cause: causeCode || null },
      error: { code: causeCode || 'OPERATION_UNKNOWN', message: text },
      now: nowIso,
    });
  } catch { /* 账本也不可用：记录停在 pending；同 key 重试只返回 pending/unknown，不重复写 */ }
  return failure('OPERATION_UNKNOWN', text, 409, false);
}

// ---------------------------------------------------------------------------
// 读操作
// ---------------------------------------------------------------------------

// 读单个日程（owner 限定，仅 active）。不存在 / 已删除 / 非本 owner → NOT_FOUND 404。
export function getCalendarItem(input = {}, depsOverride) {
  try {
    const deps = resolveDeps(input, depsOverride);
    if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
    if (!nonEmptyString(input.actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
    if (!nonEmptyString(input.id)) return failure('INVALID_INPUT', 'id 必填', 400, false);
    let event;
    try { event = deps.store.getScheduleEvent(input.actor, input.id); }
    catch (error) { return failure('STORAGE_ERROR', '读取日程失败：' + errText(error), 503, true); }
    if (!event) return failure('NOT_FOUND', '日程不存在或已删除', 404, false);
    return { ok: true, status: 'ok', event };
  } catch (error) {
    return failure('STORAGE_ERROR', '读取日程出现未预期异常：' + errText(error), 503, true);
  }
}

// 列出本 owner 的 active 日程（按 start 升序，eventStore 口径）。limit 缺省/非法 → 100；上限 500。
export function listCalendarItems(input = {}, depsOverride) {
  try {
    const deps = resolveDeps(input, depsOverride);
    if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
    if (!nonEmptyString(input.actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
    const rawLimit = Number(input.limit);
    const limit = Number.isSafeInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_LIST_LIMIT) : DEFAULT_LIST_LIMIT;
    let items;
    try { items = deps.store.listScheduleEvents(input.actor, { limit }); }
    catch (error) { return failure('STORAGE_ERROR', '读取日程列表失败：' + errText(error), 503, true); }
    if (!Array.isArray(items)) return failure('STORAGE_ERROR', '读取日程列表返回异常形状', 503, true);
    return { ok: true, status: 'ok', items, total: items.length };
  } catch (error) {
    return failure('STORAGE_ERROR', '读取日程列表出现未预期异常：' + errText(error), 503, true);
  }
}

// 目标候选（只查不改）：按 titleQuery 做大小写不敏感子串匹配，返回全部候选（精确 > 前缀 > 包含，再按 start/id）。
// 绝不自动选第一条：结果不包含任何「已选定 targetId」字段，是否唯一由调用方根据 items/total/ambiguous 判断。
// titleQuery 为空/缺省 → 返回全部 active 日程（扫描上限 500）；非字符串 → INVALID_INPUT。
// truncated：扫描结果达到 store 上限（500 行）时为 true —— 可能还有未扫描到的候选，调用方应收窄查询，不得当作完整清单。
export function findCalendarTargets(input = {}, depsOverride) {
  try {
    const deps = resolveDeps(input, depsOverride);
    if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
    if (!nonEmptyString(input.actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
    let query = '';
    if (input.titleQuery !== undefined && input.titleQuery !== null) {
      if (typeof input.titleQuery !== 'string') return failure('INVALID_INPUT', 'titleQuery 必须是字符串', 400, false);
      query = input.titleQuery.trim();
    }
    let rows;
    try { rows = deps.store.listScheduleEvents(input.actor, { limit: TARGET_SCAN_LIMIT }); }
    catch (error) { return failure('STORAGE_ERROR', '读取日程候选失败：' + errText(error), 503, true); }
    if (!Array.isArray(rows)) return failure('STORAGE_ERROR', '读取日程候选返回异常形状', 503, true);
    const needle = query.toLowerCase();
    const matched = [];
    for (const event of rows) {
      if (!event || typeof event !== 'object') continue;
      const title = String(event.title || '');
      const lower = title.toLowerCase();
      if (needle && !lower.includes(needle)) continue;
      let rank = 0;
      if (needle) {
        if (lower === needle) rank = 0;
        else if (lower.startsWith(needle)) rank = 1;
        else rank = 2;
      }
      matched.push({ event, rank });
    }
    matched.sort((a, b) => a.rank - b.rank
      || String(a.event.start || '').localeCompare(String(b.event.start || ''))
      || String(a.event.id || '').localeCompare(String(b.event.id || '')));
    const items = matched.map((entry) => entry.event);
    const truncated = rows.length >= TARGET_SCAN_LIMIT;
    return { ok: true, status: 'ok', items, total: items.length, ambiguous: items.length > 1, query, truncated };
  } catch (error) {
    return failure('STORAGE_ERROR', '查找日程候选出现未预期异常：' + errText(error), 503, true);
  }
}

// 读取一次操作账本记录（owner 限定）：status 即账本状态（pending/succeeded/failed/unknown/cancelled）；
// receipt = 成功回执（若有）；result = 落账的完整结果（成功响应或失败响应）；record = 账本原始记录（含 error/attempts/时间）。
// 无记录 / 非本 owner → NOT_FOUND 404。
// B3：读到 pending 且 updatedAt 已超过 TTL 时，与写路径同样收敛：completeOperation(unknown, OPERATION_EXPIRED) → 再读回，
//     返回 status:'unknown'（record.status='unknown'、errorCode='OPERATION_EXPIRED'）；未过期才返回 status:'pending'。
//     now/timeZone 缺省用 deps.now()/Date.now()；显式传入 input.now/input.timeZone 时由 timeContract 严格解析：
//     非法或超大有限 now → NOW_INVALID 400、非法 timeZone → TIMEZONE_INVALID 400（**不静默回落 Date.now()、不触发收敛**）。
function operationView(record) {
  const result = record.result === undefined ? null : record.result;
  const receipt = isPlainObject(result) && isPlainObject(result.receipt) ? result.receipt : null;
  return {
    ok: true,
    status: record.status,
    operationId: record.operationId,
    receipt,
    result,
    record,
  };
}

export function getCalendarOperation(input = {}, depsOverride) {
  try {
    const deps = resolveDeps(input, depsOverride);
    if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
    if (!nonEmptyString(input.actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
    if (!nonEmptyString(input.operationId)) return failure('INVALID_INPUT', 'operationId 必填', 400, false);
    // B4 顺手修：显式 now / timeZone 必须合法；非法时返回 400 错误，绝不静默回落 Date.now() 去判定 pending 是否过期/触发收敛。
    // （两者都未传时才用 deps.now()/Date.now() 取当前时刻；timeZone 显式传入即使 now 省略也会被校验。）
    let explicitNow = null;
    if (input.now !== undefined || input.timeZone !== undefined) {
      explicitNow = resolveNowStrict(input.now, input.timeZone, deps);
      if (!explicitNow.ok) return failure(explicitNow.code || 'NOW_INVALID', explicitNow.message, 400, false);
    }
    let record;
    try { record = deps.ledger.getOperation(input.actor, input.operationId); }
    catch (error) { return failure('STORAGE_ERROR', '读取操作账本失败：' + errText(error), 503, true); }
    if (!record) return failure('NOT_FOUND', '操作记录不存在或不属于当前账号', 404, false);
    if (isPlainObject(record) && record.status === 'pending') {
      const ttlMs = resolvePendingTtl(input);
      let nowInfo = explicitNow;
      if (!nowInfo) {
        // 未显式传 now/timeZone：当前时刻（deps.now() 可注入）；若注入值非法则同样失败而非静默回退。
        nowInfo = resolveNowStrict(undefined, undefined, deps);
        if (!nowInfo.ok) return failure(nowInfo.code || 'NOW_INVALID', nowInfo.message, 400, false);
      }
      const nowMs = nowInfo.ms;
      if (pendingAgeExpired(record, nowMs, ttlMs)) {
        const nowIso = nowInfo.iso;
        const message = pendingExpiredMessage(ttlMs);
        // 收敛：pending → unknown（OPERATION_EXPIRED）。即使账本写失败也不把 pending 当可执行/可重试来重放。
        try {
          deps.ledger.completeOperation({
            actor: input.actor,
            operationId: input.operationId,
            status: 'unknown',
            result: { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' },
            error: { code: 'OPERATION_EXPIRED', message },
            now: nowIso,
          });
        } catch { /* 账本不可用：下面重读仍为 pending，则按过期 unknown 视图返回 */ }
        let latest = null;
        try { latest = deps.ledger.getOperation(input.actor, input.operationId); } catch { latest = null; }
        if (isPlainObject(latest) && latest.status !== 'pending') return operationView(latest);
        // 账本未能落 unknown（仍 pending）：逻辑视图按过期 unknown 返回；原记录保留，后续调用会继续尝试收敛。
        return {
          ok: true,
          status: 'unknown',
          operationId: input.operationId,
          receipt: null,
          result: { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' },
          record: isPlainObject(latest) ? latest : record,
        };
      }
    }
    return operationView(record);
  } catch (error) {
    return failure('STORAGE_ERROR', '读取操作账本出现未预期异常：' + errText(error), 503, true);
  }
}

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

export function createCalendarItem(input = {}, depsOverride) {
  try {
    return createCalendarItemInner(input, depsOverride);
  } catch (error) {
    return failure('OPERATION_UNKNOWN', '创建日程出现未预期异常，结果未知，不自动重试：' + errText(error), 409, false);
  }
}

function createCalendarItemInner(input, depsOverride) {
  const deps = resolveDeps(input, depsOverride);
  if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
  const { actor, operationId, idempotencyKey } = input;
  if (!nonEmptyString(actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
  if (!nonEmptyString(operationId)) return failure('INVALID_INPUT', 'operationId 必填', 400, false);
  if (!nonEmptyString(idempotencyKey)) return failure('INVALID_INPUT', 'idempotencyKey 必填', 400, false);
  const nowInfo = resolveNowStrict(input.now, input.timeZone, deps);
  if (!nowInfo.ok) return failure(nowInfo.code || 'NOW_INVALID', nowInfo.message, 400, false);
  const pendingTtl = resolvePendingTtl(input);

  const rawInput = input.input === undefined ? null : input.input;
  const hashed = requestHashOf({
    v: CALENDAR_KERNEL_VERSION,
    kind: KINDS.create,
    actor,
    input: rawInput,
    timeZone: hashTimeZone(input.timeZone),
  });
  if (!hashed.ok) return failure('INVALID_INPUT', 'input 无法序列化为稳定请求指纹', 400, false);

  const begun = beginWrite({
    actor, operationId, idempotencyKey, kind: KINDS.create, requestHash: hashed.hash,
    nowIso: nowInfo.iso, nowMs: nowInfo.ms, ttlMs: pendingTtl, deps,
  });
  if (begun.done) return begun.result;

  const fail = (code, message) => completeFailed({
    actor,
    operationId,
    failurePayload: failure(code, message, statusForCode(code), false),
    nowIso: nowInfo.iso,
    deps,
  });
  const unknown = (causeCode, message) => completeUnknown({ actor, operationId, causeCode, message, nowIso: nowInfo.iso, deps });

  if (!isPlainObject(rawInput)) return fail('INVALID_INPUT', 'input 必须是 JSON 对象');
  const rawStart = rawInput.start !== undefined ? rawInput.start : rawInput.startAt;
  if (rawStart === undefined || rawStart === null || (typeof rawStart === 'string' && !rawStart.trim())) {
    return fail('TIME_MISSING', 'start 必填');
  }

  // 1) reminders 形状/上限/去重（reminders.js）：{minutesBefore}→数字、0..10080、最多 5 条、升序。
  const remindersPrep = sanitizeReminders(rawInput.reminders);
  if (!remindersPrep.ok) return fail(remindersPrep.code, remindersPrep.message);

  // 2) 【B2】timeContract 先对【原始】start/end/allDay/reminders/now/timeZone 裁决（唯一时间裁决）：
  //    · 非法日历日期（2027-02-30T09:00 / 2027-02-30）→ TIME_INVALID（不再经 eventContract/Date.parse 滚动成 3/2）；
  //    · 斜杠等非契约格式 → TIME_INVALID；小数秒按 timeContract 契约在指定 timeZone 内确定性解析；
  //    · America/New_York 等非默认时区的 naive / 纯日期 / allDay / now 全部按其墙上时间解析；
  //    · end 显式 null 等价「不设结束时间」（timeContract 允许空 end）。
  const rawEndProvided = rawInput.end !== undefined || rawInput.endAt !== undefined;
  const rawEndCandidate = rawInput.end !== undefined ? rawInput.end : rawInput.endAt;
  const rawEnd = rawEndProvided && rawEndCandidate !== null ? rawEndCandidate : undefined;
  const checked = timeContract.validateNewSchedule({
    start: rawStart,
    end: rawEnd,
    allDay: rawInput.allDay,
    reminders: remindersPrep.reminders,
    now: nowInfo.ms,
    timeZone: input.timeZone,
  });
  if (!checked.ok) return fail(checked.code, checked.message);
  // 与 timeContract 契约一致的防御性二次确认：start 必须严格晚于 now（start === now 也拒绝）。
  // timeContract 已在 validateNewSchedule 内按「start <= now → TIME_IN_PAST」裁决；这里保留同口径守卫防止回归。
  if (checked.startMs <= nowInfo.ms) {
    return fail('TIME_IN_PAST', 'start 必须晚于当前时间（start <= now 视为过去）');
  }

  // 3) 【B1】create：最终全部 reminders 的 fireAt 都必须 > now（fireAt <= now 含等于 → REMINDER_FIRE_TIME_PAST）。
  //    新版 timeContract 已内嵌同样检查；这里再经 timeContract.validateReminderFireTimes（或同公式兜底）确认一次。
  const fireCheck = checkReminderFireTimes({ startMs: checked.startMs, reminders: checked.reminders, nowMs: nowInfo.ms });
  if (!fireCheck.ok) return fail(fireCheck.code, fireCheck.message);

  // 4) eventContract 只校验非时间字段（title/location/repeat/未知字段/来源字段）。
  //    喂给它的时间字段是 timeContract 已裁决的 ISO Z / 布尔 / 升序数字数组（剥离 startAt/endAt 别名），
  //    因此它不会重新解释原始时间、也不会滚动日期或引入宿主时区。
  const safeInput = { ...rawInput, start: checked.startIso, allDay: checked.allDay, reminders: checked.reminders };
  delete safeInput.startAt;
  delete safeInput.endAt;
  if (checked.endIso === null) delete safeInput.end;
  else safeInput.end = checked.endIso;
  const normalized = normalizeEventInput(safeInput);
  if (!normalized.ok) return fail(normalizeErrorToCode(normalized.message), normalized.message);

  // 5) 落库值完全以 timeContract 的最终结果为准（与上面归一值一致）。
  const value = {
    ...normalized.value,
    start: checked.startIso,
    end: checked.endIso,
    allDay: checked.allDay,
    reminders: checked.reminders,
  };

  // 6) 写库（插入异常 → UNKNOWN，不重试）。
  let inserted;
  try {
    inserted = deps.store.insertScheduleEvent(actor, value, { now: nowInfo.iso });
  } catch (error) {
    return unknown('WRITE_THREW', '写入日程时发生异常，结果未知，不自动重试：' + errText(error));
  }
  if (!isPlainObject(inserted) || !nonEmptyString(inserted.id)) {
    return unknown('WRITE_UNCONFIRMED', '写入日程后未返回实体 id，无法确认结果，不自动重试');
  }
  const entityId = inserted.id;

  // 5) 只读回读：必须 active、version===1、字段与意图一致；否则 UNKNOWN。
  let state;
  try {
    state = deps.store.scheduleEventState(actor, entityId);
  } catch (error) {
    return unknown('READBACK_THREW', '写入后回读日程异常，结果未知，不自动重试：' + errText(error));
  }
  const event = isPlainObject(state) && state.state === 'active' && isPlainObject(state.event) ? state.event : null;
  if (!event) {
    return unknown('READBACK_NOT_ACTIVE', '写入后回读未找到 active 日程（' + entityId + '），结果未知，不自动重试');
  }
  if (eventVersionOf(event) !== 1) {
    return unknown('READBACK_VERSION_MISMATCH', '新建日程回读版本为 ' + eventVersionOf(event) + '，期望 1，结果未知，不自动重试');
  }
  const badField = mismatchField(event, value);
  if (badField) {
    return unknown('READBACK_MISMATCH', '新建日程回读字段与意图不一致（' + badField + '），结果未知，不自动重试');
  }

  // 6) 回执 + 落账 succeeded。
  const receipt = {
    operationId,
    action: CALENDAR_ACTIONS.CREATE,
    entityId,
    version: eventVersionOf(event),
    state: 'succeeded',
    at: nowInfo.iso,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    reminders: Array.isArray(event.reminders) ? event.reminders.slice() : [],
  };
  const payload = { ok: true, status: 'succeeded', receipt, event, replay: false };
  return completeSucceeded({ actor, operationId, payload, nowIso: nowInfo.iso, deps });
}

// ---------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------

export function updateCalendarItem(input = {}, depsOverride) {
  try {
    return updateCalendarItemInner(input, depsOverride);
  } catch (error) {
    return failure('OPERATION_UNKNOWN', '更新日程出现未预期异常，结果未知，不自动重试：' + errText(error), 409, false);
  }
}

function updateCalendarItemInner(input, depsOverride) {
  const deps = resolveDeps(input, depsOverride);
  if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
  const { actor, operationId, idempotencyKey, id, expectedVersion } = input;
  if (!nonEmptyString(actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
  if (!nonEmptyString(operationId)) return failure('INVALID_INPUT', 'operationId 必填', 400, false);
  if (!nonEmptyString(idempotencyKey)) return failure('INVALID_INPUT', 'idempotencyKey 必填', 400, false);
  const nowInfo = resolveNowStrict(input.now, input.timeZone, deps);
  if (!nowInfo.ok) return failure(nowInfo.code || 'NOW_INVALID', nowInfo.message, 400, false);
  const pendingTtl = resolvePendingTtl(input);

  const hashed = requestHashOf({
    v: CALENDAR_KERNEL_VERSION,
    kind: KINDS.update,
    actor,
    id: id === undefined ? null : id,
    patch: input.patch === undefined ? null : input.patch,
    expectedVersion: expectedVersion === undefined ? null : expectedVersion,
    timeZone: hashTimeZone(input.timeZone),
  });
  if (!hashed.ok) return failure('INVALID_INPUT', 'patch 无法序列化为稳定请求指纹', 400, false);

  const begun = beginWrite({
    actor, operationId, idempotencyKey, kind: KINDS.update, requestHash: hashed.hash,
    nowIso: nowInfo.iso, nowMs: nowInfo.ms, ttlMs: pendingTtl, deps,
  });
  if (begun.done) return begun.result;

  const fail = (code, message) => completeFailed({
    actor,
    operationId,
    failurePayload: failure(code, message, statusForCode(code), false),
    nowIso: nowInfo.iso,
    deps,
  });
  const unknown = (causeCode, message) => completeUnknown({ actor, operationId, causeCode, message, nowIso: nowInfo.iso, deps });

  if (!nonEmptyString(id)) return fail('INVALID_INPUT', 'id 必填');
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return fail('INVALID_EXPECTED_VERSION', 'expectedVersion 必填，且必须是 >= 1 的整数（更新必须携带乐观锁版本）');
  }
  const rawPatch = input.patch;
  if (!isPlainObject(rawPatch)) return fail('PATCH_INVALID', 'patch 必须是 JSON 对象');
  if (Object.keys(rawPatch).length === 0) return fail('PATCH_INVALID', '没有要更新的字段');

  // 1) 从【原始】patch 提取时间字段：startAt/endAt 别名翻译成 canonical start/end（end:null = 清空）；
  //    reminders 先经 sanitizeReminders 归一为数字数组（{minutesBefore}→数字、去重、≤5、0..10080，错误码对齐 timeContract）。
  const rawStart = rawPatch.start !== undefined ? rawPatch.start : rawPatch.startAt;
  const hasStart = rawStart !== undefined;
  const hasEnd = rawPatch.end !== undefined || rawPatch.endAt !== undefined;
  const rawEndCandidate = rawPatch.end !== undefined ? rawPatch.end : rawPatch.endAt;
  const hasAllDay = rawPatch.allDay !== undefined;
  const hasReminders = rawPatch.reminders !== undefined;
  const remindersPrep = hasReminders ? sanitizeReminders(rawPatch.reminders) : { ok: true, reminders: [] };
  if (!remindersPrep.ok) return fail(remindersPrep.code, remindersPrep.message);
  const timePatch = {};
  if (hasStart) timePatch.start = rawStart;
  if (hasEnd) timePatch.end = rawEndCandidate === undefined ? null : rawEndCandidate;
  if (hasAllDay) timePatch.allDay = rawPatch.allDay;
  if (hasReminders) timePatch.reminders = remindersPrep.reminders;

  // 2) 读取当前 active 实体（owner 限定）：不存在/已删/非本 owner → NOT_FOUND。
  let current;
  try {
    current = deps.store.getScheduleEvent(actor, id);
  } catch (error) {
    return unknown('READ_THREW', '读取待更新日程异常，结果未知，不自动重试：' + errText(error));
  }
  if (!current) return fail('NOT_FOUND', '日程不存在或已删除');

  // 3) 【B2】timeContract 对【原始】patch 时间字段与 existing 合并后的最终态裁决（唯一时间裁决）：
  //    · 非法日历日期（2027-02-30T09:00 等）/斜杠等非契约格式 → TIME_INVALID（绝不滚动/不按宿主 TZ 解析）；
  //    · 小数秒按 timeContract 契约在 timeZone 内确定性解析；
  //    · America/New_York 等非默认时区的 naive / 纯日期 / allDay / now 一致（existing 是 Z ISO，解析无歧义）；
  //    · patch 带 start 且新 start<=now → TIME_IN_PAST；仅 title/location/repeat/end 的过期事件不受影响。
  const checked = timeContract.validateSchedulePatch({
    patch: timePatch,
    existing: current,
    now: nowInfo.ms,
    timeZone: input.timeZone,
  });
  if (!checked.ok) return fail(checked.code, checked.message);

  // 3b) 【B1】与 timeContract 内嵌规则一致的防御性二次确认（validateSchedulePatch 已按 hasStart||hasReminders||hasAllDay 裁决；
  //     这里再经 timeContract.validateReminderFireTimes 确认一次，不改变语义）：
  //     · patch 带 start 且 checked.startMs <= nowMs → TIME_IN_PAST；
  //     · patch 触及 start/startAt/reminders/allDay 时，合并最终态的每个 fireAt 必须 > now → REMINDER_FIRE_TIME_PAST。
  //       （仅 title/location/repeat/end 的过期事件不触发；最终 reminders 为空 → 无 fireAt → 通过。）
  const touchedFire = hasStart || hasReminders || hasAllDay;
  if (hasStart && checked.startMs <= nowInfo.ms) {
    return fail('TIME_IN_PAST', 'start 必须晚于当前时间（start <= now 视为过去）');
  }
  if (touchedFire) {
    const fireCheck = checkReminderFireTimes({ startMs: checked.startMs, reminders: checked.reminders, nowMs: nowInfo.ms });
    if (!fireCheck.ok) return fail(fireCheck.code, fireCheck.message);
  }

  // 4) eventContract 只校验非时间字段（title/location/repeat/未知字段/空 patch）。喂给它的时间字段是 timeContract
  //    已裁决的 ISO Z / 布尔 / 升序数字数组（剥离 startAt/endAt），它不再重解析原始时间，不会滚动日期或受宿主 TZ 影响。
  const safePatch = { ...rawPatch };
  delete safePatch.startAt;
  delete safePatch.endAt;
  if (hasStart) safePatch.start = checked.patch.start; else delete safePatch.start;
  if (hasEnd) safePatch.end = checked.patch.end === undefined ? null : checked.patch.end; else delete safePatch.end;
  if (hasAllDay) safePatch.allDay = checked.patch.allDay; else delete safePatch.allDay;
  if (hasReminders) safePatch.reminders = checked.patch.reminders; else delete safePatch.reminders;
  const normalized = normalizeEventPatch(safePatch);
  if (!normalized.ok) return fail(normalizeErrorToCode(normalized.message), normalized.message);

  // 5) 仅保留可落库的已验证字段：时间字段取 timeContract 归一值（start/end/allDay/reminders），
  //    title/location/repeat 取 eventContract 归一值；startMs/endMs 不入库。
  const finalPatch = {};
  for (const key of STORED_FIELDS) {
    if (key === 'title' || key === 'location' || key === 'repeat') {
      if (Object.hasOwn(normalized.patch, key) && normalized.patch[key] !== undefined) finalPatch[key] = normalized.patch[key];
    } else if (Object.hasOwn(checked.patch, key) && checked.patch[key] !== undefined) {
      finalPatch[key] = checked.patch[key];
    }
  }
  const changedFields = Object.keys(finalPatch);
  if (!changedFields.length) return fail('PATCH_INVALID', 'patch 没有可更新的日程字段');

  // 6) 写前版本核对（陈旧版本 → 409，不写库、不触碰数据）。
  const currentVersion = eventVersionOf(current);
  if (currentVersion !== expectedVersion) {
    return fail('VERSION_CONFLICT', '日程已被修改：期望版本 ' + expectedVersion + '，当前版本 ' + currentVersion + '，请重新读取后再改');
  }

  // 7) 原子 CAS 写入（eventStore 在写事务内再次比对 expectedVersion）。
  let result;
  try {
    result = deps.store.updateScheduleEvent(actor, id, finalPatch, { now: nowInfo.iso, expectedVersion });
  } catch (error) {
    return unknown('WRITE_THREW', '更新日程时发生异常，结果未知，不自动重试：' + errText(error));
  }
  if (!isPlainObject(result)) return unknown('WRITE_UNCONFIRMED', '更新日程返回异常形状，结果未知，不自动重试');
  if (result.ok !== true) {
    if (result.code === 'not_found') return fail('NOT_FOUND', '日程不存在或已删除');
    if (result.code === 'version_conflict') {
      return fail('VERSION_CONFLICT', '写入时版本冲突：日程已被并发修改（当前版本 ' + String(result.currentVersion === undefined ? '未知' : result.currentVersion) + '）');
    }
    if (result.code === 'invalid_expected_version') return fail('INVALID_EXPECTED_VERSION', 'expectedVersion 非法');
    if (result.code === 'version_unavailable') return fail('VERSION_CONFLICT', '日程缺少版本信息，无法安全更新');
    return unknown('WRITE_FAILED_UNEXPECTED', '更新日程返回非预期失败（' + String(result.code || 'unknown') + '），结果未知，不自动重试');
  }

  // 7) 只读回读：必须仍 active、版本恰为 expectedVersion+1、目标字段全部生效；否则 UNKNOWN。
  let state;
  try {
    state = deps.store.scheduleEventState(actor, id);
  } catch (error) {
    return unknown('READBACK_THREW', '更新后回读日程异常，结果未知，不自动重试：' + errText(error));
  }
  const event = isPlainObject(state) && state.state === 'active' && isPlainObject(state.event) ? state.event : null;
  if (!event) {
    return unknown('READBACK_NOT_ACTIVE', '更新后回读不到 active 日程（状态 ' + String(state && state.state) + '），结果未知，不自动重试');
  }
  const expectedNextVersion = expectedVersion + 1;
  if (eventVersionOf(event) !== expectedNextVersion) {
    return unknown('READBACK_VERSION_MISMATCH', '更新后回读版本为 ' + eventVersionOf(event) + '，期望 ' + expectedNextVersion + '，结果未知，不自动重试');
  }
  const badField = mismatchField(event, finalPatch);
  if (badField) {
    return unknown('READBACK_MISMATCH', '更新后回读字段与意图不一致（' + badField + '），结果未知，不自动重试');
  }

  // 8) 回执 + 落账 succeeded。
  const receipt = {
    operationId,
    action: CALENDAR_ACTIONS.UPDATE,
    entityId: id,
    version: eventVersionOf(event),
    state: 'succeeded',
    at: nowInfo.iso,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    reminders: Array.isArray(event.reminders) ? event.reminders.slice() : [],
    changedFields,
  };
  const payload = { ok: true, status: 'succeeded', receipt, event, replay: false };
  return completeSucceeded({ actor, operationId, payload, nowIso: nowInfo.iso, deps });
}

// ---------------------------------------------------------------------------
// cancel（软删）
// ---------------------------------------------------------------------------

export function cancelCalendarItem(input = {}, depsOverride) {
  try {
    return cancelCalendarItemInner(input, depsOverride);
  } catch (error) {
    return failure('OPERATION_UNKNOWN', '取消日程出现未预期异常，结果未知，不自动重试：' + errText(error), 409, false);
  }
}

function cancelCalendarItemInner(input, depsOverride) {
  const deps = resolveDeps(input, depsOverride);
  if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
  const { actor, operationId, idempotencyKey, id, expectedVersion } = input;
  if (!nonEmptyString(actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
  if (!nonEmptyString(operationId)) return failure('INVALID_INPUT', 'operationId 必填', 400, false);
  if (!nonEmptyString(idempotencyKey)) return failure('INVALID_INPUT', 'idempotencyKey 必填', 400, false);
  const nowInfo = resolveNowStrict(input.now, input.timeZone, deps);
  if (!nowInfo.ok) return failure(nowInfo.code || 'NOW_INVALID', nowInfo.message, 400, false);
  const pendingTtl = resolvePendingTtl(input);

  const hashed = requestHashOf({
    v: CALENDAR_KERNEL_VERSION,
    kind: KINDS.cancel,
    actor,
    id: id === undefined ? null : id,
    expectedVersion: expectedVersion === undefined ? null : expectedVersion,
  });
  if (!hashed.ok) return failure('INVALID_INPUT', '取消请求无法序列化为稳定请求指纹', 400, false);

  const begun = beginWrite({
    actor, operationId, idempotencyKey, kind: KINDS.cancel, requestHash: hashed.hash,
    nowIso: nowInfo.iso, nowMs: nowInfo.ms, ttlMs: pendingTtl, deps,
  });
  if (begun.done) return begun.result;

  const fail = (code, message) => completeFailed({
    actor,
    operationId,
    failurePayload: failure(code, message, statusForCode(code), false),
    nowIso: nowInfo.iso,
    deps,
  });
  const unknown = (causeCode, message) => completeUnknown({ actor, operationId, causeCode, message, nowIso: nowInfo.iso, deps });

  if (!nonEmptyString(id)) return fail('INVALID_INPUT', 'id 必填');
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return fail('INVALID_EXPECTED_VERSION', 'expectedVersion 必填，且必须是 >= 1 的整数（取消必须携带乐观锁版本）');
  }

  // 1) 读取当前 active 实体（owner 限定）：不存在/已删（含并发已删）/非本 owner → NOT_FOUND。
  let current;
  try {
    current = deps.store.getScheduleEvent(actor, id);
  } catch (error) {
    return unknown('READ_THREW', '读取待取消日程异常，结果未知，不自动重试：' + errText(error));
  }
  if (!current) return fail('NOT_FOUND', '日程不存在或已删除');

  // 2) 写前版本核对（陈旧版本 → 409，不写库）。
  const currentVersion = eventVersionOf(current);
  if (currentVersion !== expectedVersion) {
    return fail('VERSION_CONFLICT', '日程已被修改：期望版本 ' + expectedVersion + '，当前版本 ' + currentVersion + '，请重新读取后再取消');
  }

  // 3) 原子 CAS 软删（eventStore 在写事务内再次比对 expectedVersion）。
  let result;
  try {
    result = deps.store.softDeleteScheduleEvent(actor, id, { now: nowInfo.iso, expectedVersion });
  } catch (error) {
    return unknown('WRITE_THREW', '取消日程时发生异常，结果未知，不自动重试：' + errText(error));
  }
  if (!isPlainObject(result)) return unknown('WRITE_UNCONFIRMED', '取消日程返回异常形状，结果未知，不自动重试');
  if (result.ok !== true) {
    if (result.code === 'not_found') return fail('NOT_FOUND', '日程不存在或已删除');
    if (result.code === 'version_conflict') {
      return fail('VERSION_CONFLICT', '写入时版本冲突：日程已被并发修改（当前版本 ' + String(result.currentVersion === undefined ? '未知' : result.currentVersion) + '）');
    }
    if (result.code === 'invalid_expected_version') return fail('INVALID_EXPECTED_VERSION', 'expectedVersion 非法');
    if (result.code === 'version_unavailable') return fail('VERSION_CONFLICT', '日程缺少版本信息，无法安全取消');
    return unknown('WRITE_FAILED_UNEXPECTED', '取消日程返回非预期失败（' + String(result.code || 'unknown') + '），结果未知，不自动重试');
  }

  // 4) 写后回读：scheduleEventState 必须 deleted 且版本 +1；getScheduleEvent 必须读不到（active 视图已消失）。
  let state;
  try {
    state = deps.store.scheduleEventState(actor, id);
  } catch (error) {
    return unknown('READBACK_THREW', '取消后回读日程状态异常，结果未知，不自动重试：' + errText(error));
  }
  if (!isPlainObject(state) || state.state !== 'deleted' || !isPlainObject(state.event)) {
    return unknown('READBACK_NOT_DELETED', '取消后回读状态不是 deleted（' + String(state && state.state) + '），结果未知，不自动重试');
  }
  let active;
  try {
    active = deps.store.getScheduleEvent(actor, id);
  } catch (error) {
    return unknown('READBACK_THREW', '取消后回读 active 视图异常，结果未知，不自动重试：' + errText(error));
  }
  if (active) {
    return unknown('READBACK_STILL_ACTIVE', '取消后 getScheduleEvent 仍返回实体，结果未知，不自动重试');
  }
  const deletedEvent = state.event;
  const expectedNextVersion = expectedVersion + 1;
  if (eventVersionOf(deletedEvent) !== expectedNextVersion) {
    return unknown('READBACK_VERSION_MISMATCH', '取消后回读版本为 ' + eventVersionOf(deletedEvent) + '，期望 ' + expectedNextVersion + '，结果未知，不自动重试');
  }

  // 5) 回执 + 落账 succeeded（cancel 不返回 event：实体已软删；回执带 deletedAt 与最终版本）。
  const receipt = {
    operationId,
    action: CALENDAR_ACTIONS.CANCEL,
    entityId: id,
    version: eventVersionOf(deletedEvent),
    state: 'succeeded',
    at: nowInfo.iso,
    title: deletedEvent.title,
    deletedAt: state.deletedAt || nowInfo.iso,
  };
  const payload = { ok: true, status: 'succeeded', receipt, replay: false };
  return completeSucceeded({ actor, operationId, payload, nowIso: nowInfo.iso, deps });
}

// ---------------------------------------------------------------------------
// executeCalendarActions（批量：每项独立账本记录、独立回执、部分成功不回滚）
// ---------------------------------------------------------------------------

export function executeCalendarActions(input = {}, depsOverride) {
  try {
    return executeCalendarActionsInner(input, depsOverride);
  } catch (error) {
    return failure('OPERATION_UNKNOWN', '批量执行出现未预期异常，结果未知，不自动重试：' + errText(error), 409, false);
  }
}

function batchItemFailure(index, code, message) {
  return failure(code, 'actions[' + index + '] ' + message, statusForCode(code), false);
}

function executeCalendarActionsInner(input, depsOverride) {
  const deps = resolveDeps(input, depsOverride);
  if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
  const { actor } = input;
  if (!nonEmptyString(actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
  if (!Array.isArray(input.actions)) return failure('INVALID_INPUT', 'actions 必须是数组', 400, false);
  const nowInfo = resolveNowStrict(input.now, input.timeZone, deps);
  if (!nowInfo.ok) return failure(nowInfo.code || 'NOW_INVALID', nowInfo.message, 400, false);

  const batchOperationId = nonEmptyString(input.operationId) ? input.operationId : null;
  const batchKeyPrefix = nonEmptyString(input.idempotencyKey) ? input.idempotencyKey : null;
  // 仅顶层 idempotencyKey 派生 operationId 时使用的 actor-scoped 前缀（B4；同 owner 同 key 稳定，不同 owner 不同）。
  const derivedOperationPrefix = batchKeyPrefix ? actorScopedBatchOperationPrefix(actor, batchKeyPrefix) : null;
  const batchTimeZone = input.timeZone;

  const items = [];
  const itemOperationIds = [];

  for (let index = 0; index < input.actions.length; index += 1) {
    const rawAction = input.actions[index];
    let itemResult = null;
    let itemOperationId = null;
    try {
      if (!isPlainObject(rawAction)) {
        itemResult = batchItemFailure(index, 'INVALID_INPUT', '必须是对象');
      } else {
        const rawKind = typeof rawAction.action === 'string' ? rawAction.action.trim().toLowerCase() : '';
        const actionKind = rawKind === 'delete' ? CALENDAR_ACTIONS.CANCEL : rawKind;
        const ownOperationId = nonEmptyString(rawAction.operationId) ? rawAction.operationId : null;
        const ownKey = nonEmptyString(rawAction.idempotencyKey) ? rawAction.idempotencyKey : null;
        // 批级键派生（B4）：项自带优先；显式顶层 operationId → `${opId}#${index}`（调用方保证全局唯一）；
        // 仅顶层 idempotencyKey → `op-${sha256(actor+'\0'+key).slice(0,32)}#${index}`（混入 actor，不同 owner 不撞全局主键、
        // 不可被他人预占位）；itemKey 仍 owner 级 UNIQUE = `${顶层key}#${index}`（不同 owner 可相同）。
        itemOperationId = ownOperationId
          || (batchOperationId ? batchOperationId + '#' + index : null)
          || (derivedOperationPrefix ? derivedOperationPrefix + '#' + index : null);
        const itemKey = ownKey || (batchKeyPrefix ? batchKeyPrefix + '#' + index : (itemOperationId ? itemOperationId + '#key' : null));
        if (!itemOperationId || !itemKey) {
          itemOperationId = itemOperationId || null;
          itemResult = batchItemFailure(index, 'INVALID_INPUT', '缺少 operationId/idempotencyKey（每项必须有独立幂等身份）');
        } else if (actionKind !== CALENDAR_ACTIONS.CREATE && actionKind !== CALENDAR_ACTIONS.UPDATE && actionKind !== CALENDAR_ACTIONS.CANCEL) {
          itemResult = batchItemFailure(index, 'INVALID_INPUT', '不支持的动作：' + String(rawAction.action) + '（仅支持 create/update/cancel）');
        } else {
          const itemNow = rawAction.now !== undefined ? rawAction.now : (input.now !== undefined ? input.now : nowInfo.iso);
          const itemTimeZone = rawAction.timeZone !== undefined ? rawAction.timeZone : batchTimeZone;
          const common = {
            actor,
            operationId: itemOperationId,
            idempotencyKey: itemKey,
            now: itemNow,
            timeZone: itemTimeZone,
            pendingTtlMs: rawAction.pendingTtlMs !== undefined ? rawAction.pendingTtlMs : input.pendingTtlMs,
          };
          if (actionKind === CALENDAR_ACTIONS.CREATE) {
            itemResult = createCalendarItem({ ...common, input: rawAction.input }, deps);
          } else if (actionKind === CALENDAR_ACTIONS.UPDATE) {
            itemResult = updateCalendarItem({ ...common, id: rawAction.id, patch: rawAction.patch, expectedVersion: rawAction.expectedVersion }, deps);
          } else {
            itemResult = cancelCalendarItem({ ...common, id: rawAction.id, expectedVersion: rawAction.expectedVersion }, deps);
          }
        }
      }
    } catch (error) {
      itemResult = failure('OPERATION_UNKNOWN', 'actions[' + index + '] 执行异常，结果未知，不自动重试：' + errText(error), 409, false);
    }
    if (!isPlainObject(itemResult) || typeof itemResult.ok !== 'boolean') {
      itemResult = failure('OPERATION_UNKNOWN', 'actions[' + index + '] 返回非预期结果，结果未知，不自动重试', 409, false);
    }
    items.push(itemResult);
    itemOperationIds.push(itemOperationId);
  }

  let okCount = 0;
  let failedKnown = 0;
  let unknownCount = 0;
  for (const item of items) {
    if (item.ok === true) okCount += 1;
    else if (item.code === 'OPERATION_UNKNOWN' || item.code === 'OPERATION_PENDING') unknownCount += 1;
    else failedKnown += 1;
  }
  let status;
  if (okCount === items.length) status = 'succeeded';
  else if (unknownCount > 0) status = 'unknown';
  else if (okCount > 0) status = 'partial';
  else status = 'failed';

  const partial = status === 'partial' || (status === 'unknown' && okCount > 0);
  const receiptItems = items.map((item, index) => {
    if (item.ok === true) {
      return {
        ok: true,
        operationId: item.receipt.operationId,
        action: item.receipt.action,
        entityId: item.receipt.entityId === undefined ? null : item.receipt.entityId,
        version: item.receipt.version === undefined ? null : item.receipt.version,
        state: 'succeeded',
        replay: item.replay === true,
      };
    }
    return {
      ok: false,
      operationId: itemOperationIds[index] || null,
      code: item.code,
      message: item.message,
      status: item.status,
      retryable: item.retryable === true,
    };
  });
  const receipt = {
    operationId: batchOperationId,
    action: 'execute',
    entityId: null,
    version: null,
    state: status,
    at: nowInfo.iso,
    partial,
    total: items.length,
    succeeded: okCount,
    failed: failedKnown,
    unknown: unknownCount,
    items: receiptItems,
  };
  const replay = items.length > 0 && items.every((item) => item.ok === true && item.replay === true);

  if (status === 'succeeded') {
    return { ok: true, status: 'succeeded', receipt, items, replay };
  }
  const code = status === 'unknown' ? 'OPERATION_UNKNOWN' : (status === 'partial' ? 'PARTIAL_FAILURE' : 'BATCH_FAILED');
  const message = status === 'unknown'
    ? '批量执行中有 ' + unknownCount + ' 项结果未知（未自动重试），成功 ' + okCount + ' 项已保留，已知失败 ' + failedKnown + ' 项；请先对账，勿整批重试新键'
    : (status === 'partial'
      ? '部分成功：成功 ' + okCount + ' 项已保留，失败 ' + failedKnown + ' 项未生效；可用相同 key 重放已成功项，仅对失败项用新键修正后重试'
      : '全部失败：' + failedKnown + ' 项均未生效');
  // 批量非全成功：失败信封字段 + 逐项 items/receipt（部分成功必须逐项可核对，不能只给一个聚合布尔）。
  return { ok: false, status, code, message, retryable: false, receipt, items, replay };
}
