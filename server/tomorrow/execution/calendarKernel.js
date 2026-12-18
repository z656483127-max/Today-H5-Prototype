// Phase 1 日历/提醒确定性执行内核（calendarKernel，2026-12-17，phase0-1-stability）。
// 位置：L4 执行/编排层（server/tomorrow/execution）——不直接碰 SQLite：校验/存储经 calendar/eventContract、
// calendar/timeContract、calendar/eventStore；幂等/重放/终态经 execution/operationLedger。零模型调用、零自然语言解析。
//
// Phase 1.5A 双时钟（2026-12-17）：
//   · executionNow：服务端可信执行时钟，只来自 deps.clock（函数 / {nowMs} / 旧 deps.now 函数；生产默认系统 Date.now()）。
//     用于：账本 createdAt/updatedAt、pending TTL 计龄、eventStore created_at/updated_at、receipt.at、verification.verifiedAt、
//     reconcile.verifiedAt，以及全部 start>now / fireAt>now 合法性裁决（timeContract 为唯一裁决）。
//   · referenceNow / 兼容 input.now：仅业务参考（只做形状校验；非法 NOW_INVALID/TIMEZONE_INVALID 在 begin 前拒绝），
//     绝不决定 TTL、账本/事件时间戳、receipt.at，也不决定 start/fireAt 合法性（本内核无自然语言相对时间解析）。
//   · deps.pendingTtlMs 仅服务端/测试可覆盖 TTL（默认 PENDING_TTL_MS=30s）；请求 input.pendingTtlMs / rawAction.pendingTtlMs 忽略。
//
// 一次写操作的确定性流程（create / update / cancel）：
//   1) 信封校验 + 采样 exec1=deps.clock()；校验 timeZone / 业务参考 now 形状（均在写账本前拒绝）。
//   2) requestHash = SHA-256(canonical {v, kind, actor, 目标 id / 原始 input|patch / expectedVersion / timeZone})。
//      只含「请求身份」：不含 now / referenceNow / pendingTtlMs / deps；对象键序无关；原始参数任何不同视为不同请求。
//   3) beginOperation（now=exec1.iso）：新请求 → pending；同 key 同 hash 同 op 同 kind → replay（直接返回原结果，不校验/不写）。
//      · replay pending 按 updatedAt 用可信 exec1.ms 计龄（TTL 30s，deps.pendingTtlMs 可覆盖）：
//        未过期 → OPERATION_PENDING(409, retryable:true)；已过期 → completeOperation(unknown, OPERATION_EXPIRED, now=exec1.iso)
//        → OPERATION_UNKNOWN(409, retryable:false)，绝不重新执行写入；complete 非 ok 时重读账本按真实终态重放/返回。
//   4) 校验与写入（仅 started 后）——时间裁决严格以 timeContract 为先，初始 now=exec1.ms：
//        a) reminders 形状/上限/去重：kernel sanitizeReminders（0..10080、≤5、{minutesBefore}→数字、幂等去重升序），再交 timeContract 复核；
//        b) timeContract.validateNewSchedule / validateSchedulePatch 直接吃【原始】start/end/allDay/reminders/now/timeZone：
//           非法日历日期/斜杠等非契约格式/宿主时区歧义一律由它裁决；落库 start/end/allDay/reminders 完全采用其归一返回值；
//           start<=now → TIME_IN_PAST；fireAt=startMs-minutesBefore*60000 必须 >now，否则 REMINDER_FIRE_TIME_PAST；
//           update 仅 patch 触及 start/startAt/reminders/allDay 时按合并最终态重验 start/fireAt；
//        c) eventContract 只负责非时间字段（title/location/repeat/未知字段/空 patch），喂入的已是 timeContract 归一值；
//        d) update/cancel 先 getScheduleEvent（owner 限定、active）→ NOT_FOUND；写前版本比对 → VERSION_CONFLICT；写事务内 CAS；
//        e) 提交前新鲜 exec2=deps.clock()：create/update 用原始时间字段再跑 timeContract（迟到执行 start 已过 / fireAt 已过 →
//           TIME_IN_PAST / REMINDER_FIRE_TIME_PAST，不写库、不产生 effect，账本记 failed，updatedAt=exec2.iso）；写库 now=exec2.iso；
//        f) eventStore 同一 SQL 写 operation_id/operation_action（create/update/cancel），060 触发器同事务写 effect；
//           写后只读回读 scheduleEventState 核对 state/version/字段，并回读 getScheduleOperationEffect 核对
//           entityId/action/resultingVersion 一致，否则 UNKNOWN（不谎报成功）；cancel 另读 getScheduleEvent 必须为 null；
//        g) 回执 at / completeOperation now 均用 exec2.iso。
//   5) completeOperation：成功 succeeded（result=完整成功响应，供重放原样返回）；
//        确定性失败（校验/404/409）→ failed（result=失败响应，error={code,message}）；
//        写入抛错 / 写后回读抛错或与意图不一致 / effect 缺失或不一致 / 账本未能记录成功 → unknown（终态，不自动重试）。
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
//   getCalendarOperation：{ ok:true, status:<ledger status>, operationId, receipt, result, record, verification }；
//     verification = 最新独立核实记录（tomorrow_operation_verifications）或 null；不改写/不伪装 ledger 的 status。
//     无记录/非本 owner → NOT_FOUND 404；pending 且可信执行时钟计龄超 TTL（input.now/timeZone/pendingTtlMs 一律忽略）→
//     收敛 unknown(OPERATION_EXPIRED) 后返回（record 为账本最新记录；verification 照常返回）。
//   reconcileCalendarOperation({actor, operationId}, deps?)：只读业务 + 写 verification；绝不重试/不写业务/不改写 ledger 的
//     status/result/error。有 effect → confirmed_committed（entityId/resultingVersion/currentState/currentVersion/evidence；
//     实体后改/后删/缺失仍 committed）；unknown 无 effect → confirmed_not_committed；pending 未到期 → OPERATION_PENDING 409；
//     过期 pending 先按可信时钟收敛 unknown 再核实；非 unknown 不产生新核实；跨 owner/不存在 → NOT_FOUND 404；失败 fail-closed。
//   executeCalendarActions（批量）：每项独立 operationId/idempotencyKey、独立账本记录、独立回执；前项成功不回滚。
//     · 全部成功：{ ok:true, status:'succeeded', receipt(聚合), items:[逐项结果], replay }
//     · 部分成功（无未知项）：{ ok:false, status:'partial', code:'PARTIAL_FAILURE', message, retryable:false, receipt, items, replay }
//     · 全部已知失败：{ ok:false, status:'failed', code:'BATCH_FAILED', message, retryable:false, receipt, items, replay }
//     · 含未知/未定项：{ ok:false, status:'unknown', code:'OPERATION_UNKNOWN', message, retryable:false, receipt, items, replay }
//       （聚合结论看 status / receipt.state；只有 succeeded 才代表全部成功；partial 时 receipt.partial=true）
//     · 批级信封错误（actor 缺失 / actions 非数组 / 批级 timeZone/referenceNow(now) 形状非法）：严格固定 5 键失败形状，不执行任何项。
//     · 批级操作键（Phase 1.5B 复审修订：内容+显式键稳定 token，非数组下标；**无 occurrence 自动区分**）：顶层 operationId / idempotencyKey 可单独/同时提供；项自带键优先。
//       token = SHA-256(canonical JSON(identity)) 的 64 位 hex；identity 与单项 requestHash 字段一致（去掉 now/referenceNow/deps/pendingTtlMs 等非身份字段）
//       **并纳入规范化显式项级键 ownOperationId/ownKey**：create {action,input,timeZone(effective),ownOperationId,ownKey}；
//       update {action,id,patch,expectedVersion,timeZone(effective),ownOperationId,ownKey}；cancel {action,id,expectedVersion,ownOperationId,ownKey}。
//         operationId = 项.operationId || (顶层 operationId ? `${topOpId}:${token}` : (顶层 idempotencyKey ? `op-${sha256(actor+'\0'+topKey).slice(0,32)}:${token}` : null))
//         idempotencyKey = 项.idempotencyKey || (顶层 idempotencyKey ? `${topKey}:${token}` : (operationId ? `${operationId}:key` : null))
//       owner 隔离：仅顶层 key 的 opId 前缀混入 actor；itemKey 为 owner 级 UNIQUE `${topKey}:${token}`；仅顶层 operationId：`${topOpId}:${token}` / `${opId}:key`。
//       **重复身份拒绝**：批预检若两项 identity 完全相同（同内容且同显式项级键/都无键）→ 整批拒绝 DUPLICATE_ITEM_IDENTITY（status:'failed'，零业务写/零账本写），
//       要求重复同内容动作分别提供不同的项级 operationId/idempotencyKey；重试协议：同顶层 key 重排/仅修失败项可 replay，成功项自动回放，失败项内容变化→新 token 执行。
//
// 依赖注入（仅测试/对账用）：所有导出函数接受可选第二参数 deps（或入参里的 deps 字段），可覆盖
//   { ledger:{beginOperation,completeOperation,getOperation,findOperationByIdempotency,getOperationVerification,saveOperationVerification},
//     store:{getScheduleEvent,listScheduleEvents,insertScheduleEvent,updateScheduleEvent,softDeleteScheduleEvent,scheduleEventState,getScheduleOperationEffect},
//     clock:()=>number|Date|ISO字符串（或 {nowMs}/{now}/{nowIso}；兼容旧 now:()=>number），pendingTtlMs?:number }
//   或顶层直接给同名函数（如 { insertScheduleEvent }）。生产默认使用真实 operationLedger / eventStore / 系统时钟。
//   deps 不进入 requestHash；重放路径不会触碰 store；reconcile 不触碰写 store。
import { createHash } from 'node:crypto';
import {
  beginOperation as ledgerBeginOperation,
  completeOperation as ledgerCompleteOperation,
  getOperation as ledgerGetOperation,
  findOperationByIdempotency as ledgerFindOperation,
  getOperationVerification as ledgerGetOperationVerification,
  saveOperationVerification as ledgerSaveOperationVerification,
} from './operationLedger.js';
import {
  getScheduleEvent,
  listScheduleEvents,
  insertScheduleEvent,
  updateScheduleEvent,
  softDeleteScheduleEvent,
  scheduleEventState,
  getScheduleOperationEffect,
} from '../calendar/eventStore.js';
import {
  eventTimeZoneOf,
  normalizeEventInput,
  normalizeEventPatch,
} from '../calendar/eventContract.js';
import * as timeContract from '../calendar/timeContract.js';

const { DEFAULT_TIME_ZONE } = timeContract;

export const CALENDAR_KERNEL_VERSION = 1;

// pending 记录超过 TTL 未收尾 → 收敛为 unknown（OPERATION_EXPIRED）。
// Phase 1.5A：TTL 固定 30s，只用可信执行时钟（deps.clock）计龄；input.pendingTtlMs 请求参数不再生效，
// 仅服务端/测试可通过 deps.pendingTtlMs 覆盖（见 resolvePendingTtl）。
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
  DUPLICATE_ITEM_IDENTITY: 'DUPLICATE_ITEM_IDENTITY',
  TIMEZONE_CHANGE_REQUIRES_TIME: 'TIMEZONE_CHANGE_REQUIRES_TIME',
  TIMEZONE_UNAVAILABLE: 'TIMEZONE_UNAVAILABLE',
  TIMEZONE_RECURRENCE_UNSUPPORTED: 'TIMEZONE_RECURRENCE_UNSUPPORTED',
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
const STORED_FIELDS = Object.freeze(['title', 'start', 'end', 'allDay', 'timeZone', 'location', 'repeat', 'reminders']);

const DEFAULT_LEDGER = Object.freeze({
  beginOperation: ledgerBeginOperation,
  completeOperation: ledgerCompleteOperation,
  getOperation: ledgerGetOperation,
  findOperationByIdempotency: ledgerFindOperation,
  getOperationVerification: ledgerGetOperationVerification,
  saveOperationVerification: ledgerSaveOperationVerification,
});

const DEFAULT_STORE = Object.freeze({
  getScheduleEvent,
  listScheduleEvents,
  insertScheduleEvent,
  updateScheduleEvent,
  softDeleteScheduleEvent,
  scheduleEventState,
  getScheduleOperationEffect,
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
    case 'TIMEZONE_UNAVAILABLE':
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
  // 可信执行时钟（Phase 1.5A）：deps.clock（函数 / {nowMs} / {now} / {nowIso}）；兼容旧 deps.now 函数（仍只作可信时钟）。
  // 绝不从 input.now / input.referenceNow / input.executionNow / input.pendingTtlMs 读取执行时钟或 TTL。
  let clock = null;
  if (typeof raw.clock === 'function') clock = raw.clock;
  else if (isPlainObject(raw.clock)) {
    if (typeof raw.clock.nowMs === 'function') clock = () => raw.clock.nowMs();
    else if (typeof raw.clock.now === 'function') clock = () => raw.clock.now();
    else if (typeof raw.clock.nowIso === 'function') clock = () => raw.clock.nowIso();
  }
  if (!clock && typeof raw.now === 'function') clock = raw.now;
  // TTL 覆盖仅接受服务端/测试依赖注入（deps.pendingTtlMs）；请求体 input.pendingTtlMs / rawAction.pendingTtlMs 被忽略。
  const ttlCandidate = raw.pendingTtlMs === undefined || raw.pendingTtlMs === null ? NaN : Number(raw.pendingTtlMs);
  const pendingTtlMs = Number.isFinite(ttlCandidate) && ttlCandidate >= 0 ? ttlCandidate : null;
  return { ledger, store, clock, pendingTtlMs };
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

// B4 + Phase 1.5B（复审修订）：只传顶层 idempotencyKey 时，派生 item operationId 前缀必须混入 actor。
// operationId 是账本全局主键：若只用 key 派生，不同 owner 用同一顶层 key 会撞主键——第二个 owner 被
// OPERATION_CONFLICT 拒绝，且先到者可用失败记录占位阻塞他人。这里取 sha256(actor + '\0' + key).slice(0,32) 作为
// owner+key 的稳定指纹：同 owner 同 key 确定性一致（整批可重放），不同 owner 必不同（互不冲突、无法预占位）。
// itemKey 仍为 owner 级 UNIQUE（`${topKey}:${token}`，跨 owner 可相同）；item 身份后缀为稳定 token（内容 + 规范化显式项级键）。
function actorScopedBatchOperationPrefix(actor, batchKeyPrefix) {
  const digest = createHash('sha256').update(String(actor) + '\u0000' + String(batchKeyPrefix)).digest('hex').slice(0, 32);
  return 'op-' + digest;
}

// Phase 1.5B（复审修订 B1）：batch 隐式派生改为「内容 + 显式项级键 稳定 token」；**不再用 occurrence 自动区分重复项**。
// identity 字段（与单项 requestHash 字段一致；排除 now/referenceNow/deps/pendingTtlMs 等非身份字段）：
//   create → { action:'create', input, timeZone(effective), ownOperationId, ownKey }
//   update → { action:'update', id, patch, expectedVersion, timeZone(effective), ownOperationId, ownKey }
//   cancel → { action:'cancel', id, expectedVersion, ownOperationId, ownKey }
// ownOperationId/ownKey 为规范化后的显式项级键（nonEmptyString 原样，否则 null）：显式键项因此与同内容隐式项身份不同、互不消耗 occurrence。
// token = SHA-256(canonical JSON(identity)) 的 64 位小写 hex。身份完全相同的重复项（同内容且同显式键/都无键）在批预检被整批拒绝
// （DUPLICATE_ITEM_IDENTITY，零业务写/零账本写）；重复同内容动作必须由调用方分别提供不同的项级 operationId/idempotencyKey。
function normalizeOwnItemKey(value) {
  return nonEmptyString(value) ? value : null;
}

function batchActionIdentity(actionKind, rawAction, effectiveTimeZone, ownOperationId, ownKey) {
  const own = {
    ownOperationId: ownOperationId === undefined ? null : ownOperationId,
    ownKey: ownKey === undefined ? null : ownKey,
  };
  if (actionKind === CALENDAR_ACTIONS.CREATE) {
    return {
      action: CALENDAR_ACTIONS.CREATE,
      input: rawAction.input === undefined ? null : rawAction.input,
      timeZone: hashTimeZone(effectiveTimeZone),
      ...own,
    };
  }
  if (actionKind === CALENDAR_ACTIONS.UPDATE) {
    return {
      action: CALENDAR_ACTIONS.UPDATE,
      id: rawAction.id === undefined ? null : rawAction.id,
      patch: rawAction.patch === undefined ? null : rawAction.patch,
      expectedVersion: rawAction.expectedVersion === undefined ? null : rawAction.expectedVersion,
      timeZone: hashTimeZone(effectiveTimeZone),
      ...own,
    };
  }
  return {
    action: CALENDAR_ACTIONS.CANCEL,
    id: rawAction.id === undefined ? null : rawAction.id,
    expectedVersion: rawAction.expectedVersion === undefined ? null : rawAction.expectedVersion,
    ...own,
  };
}

// 由 (token, 规范化 own keys, 顶层上下文) 派生本项最终 operationId / idempotencyKey。
// 显式项级键最高优先：ownOperationId 优先于派生 opId；ownKey 优先于派生 itemKey（仅给一个键时另一个仍按 token 稳定派生）。
function deriveBatchItemKeys({ ownOperationId, ownKey, token, batchOperationId, derivedOperationPrefix, batchKeyPrefix }) {
  const itemOperationId = ownOperationId
    || (batchOperationId ? (token ? batchOperationId + ':' + token : null) : null)
    || (derivedOperationPrefix ? (token ? derivedOperationPrefix + ':' + token : null) : null);
  const itemKey = ownKey
    || (batchKeyPrefix
      ? (token ? batchKeyPrefix + ':' + token : null)
      : (itemOperationId ? itemOperationId + ':key' : null));
  return { itemOperationId, itemKey };
}

// 预扫描整批动作：为每个可识别对象项计算 actionKind / 规范化 own keys / token / identityKey，并按 identityKey 分组。
// 非对象/不支持动作 → plan=null（逐项处理仍给 INVALID_INPUT）；内容无法 canonical（循环引用等）→ token=null（不派生身份，逐项走原校验失败）。
// groups: identityKey → [indices]；任一组长度 >1 即存在「身份完全相同」的重复项（同内容且同显式键/都无键）→ 调用方整批拒绝。
function planBatchItemIdentities(actions, batchTimeZone) {
  const plans = [];
  const groups = new Map();
  for (let index = 0; index < actions.length; index += 1) {
    const rawAction = actions[index];
    if (!isPlainObject(rawAction)) { plans.push(null); continue; }
    const rawKind = typeof rawAction.action === 'string' ? rawAction.action.trim().toLowerCase() : '';
    const actionKind = rawKind === 'delete' ? CALENDAR_ACTIONS.CANCEL : rawKind;
    if (actionKind !== CALENDAR_ACTIONS.CREATE && actionKind !== CALENDAR_ACTIONS.UPDATE && actionKind !== CALENDAR_ACTIONS.CANCEL) {
      plans.push(null);
      continue;
    }
    const effectiveTimeZone = rawAction.timeZone !== undefined ? rawAction.timeZone : batchTimeZone;
    const ownOperationId = normalizeOwnItemKey(rawAction.operationId);
    const ownKey = normalizeOwnItemKey(rawAction.idempotencyKey);
    try {
      const identity = batchActionIdentity(actionKind, rawAction, effectiveTimeZone, ownOperationId, ownKey);
      const identityKey = JSON.stringify(canonical(identity));
      const token = createHash('sha256').update(identityKey).digest('hex');
      plans.push({ actionKind, ownOperationId, ownKey, token, identityKey });
      if (!groups.has(identityKey)) groups.set(identityKey, []);
      groups.get(identityKey).push(index);
    } catch {
      plans.push({ actionKind, ownOperationId, ownKey, token: null, identityKey: null });
    }
  }
  return { plans, groups };
}

function inDateRange(ms) {
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_DATE_MS;
}

// 单个时刻值的严格归一（B2）：字符串形态只交给 timeContract 解析（显式 timeZone；拒绝非法日历日/斜杠等非契约格式/宿主 TZ 兜底）；
// 数字 / Date 做 Date 可表示范围检查（超出 → NOW_INVALID，而不是让 toISOString() 抛 RangeError 变成 UNKNOWN）。
// 返回 {ok:true, ms, iso} 或 {ok:false, code, message}。
// 用于：① 业务参考 now（input.referenceNow / 兼容 input.now）的合法性校验；② 可信时钟返回值解析（sampleExecutionNow）。
// 优先调用 timeContract.resolveNowInstant（time-dev 精确助手）；若不存在（旧版 timeContract），退化为 validateNewSchedule 解析路径。
function resolveNowStrict(rawNow, timeZone) {
  const raw = rawNow;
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

// 可信执行时钟采样（Phase 1.5A）：只来自 deps.clock（或兼容旧 deps.now 函数）；生产默认系统时钟 Date.now()。
// 绝不读取 input.now / input.referenceNow / input.executionNow / input.pendingTtlMs。
// 返回 {ok:true, ms, iso} 或 {ok:false, message}。每次调用采一次新鲜值（写前新鲜重校验用第二次采样）。
function sampleExecutionNow(deps) {
  let raw;
  try {
    raw = deps && typeof deps.clock === 'function' ? deps.clock() : Date.now();
  } catch (error) {
    return { ok: false, message: '可信执行时钟抛出异常：' + errText(error) };
  }
  const resolved = resolveNowStrict(raw, undefined);
  if (!resolved.ok) return { ok: false, message: resolved.message || '可信执行时钟返回值非法' };
  return resolved;
}

// 校验 timeZone（若显式传入）：用可信时刻作为一个合法值调用 timeContract 的时区校验路径；非法 → TIMEZONE_INVALID。
function validateTimeZoneStrict(timeZone, execNowMs) {
  if (timeZone === undefined || timeZone === null) return { ok: true };
  const check = resolveNowStrict(execNowMs, timeZone);
  if (!check.ok) return { ok: false, code: check.code || 'TIMEZONE_INVALID', message: check.message };
  return { ok: true };
}

// 业务参考 now：input.referenceNow 优先，兼容旧 input.now；仅做形状合法性校验（非法 → NOW_INVALID / TIMEZONE_INVALID），
// **不参与** start/fireAt 合法性判定、TTL、账本 createdAt/updatedAt、eventStore 时间戳、receipt.at、verification.verifiedAt。
// 未传 → {ok:true, provided:false}。
function resolveReferenceNow(input, timeZone) {
  const raw = input && input.referenceNow !== undefined
    ? input.referenceNow
    : (input ? input.now : undefined);
  if (raw === undefined) return { ok: true, provided: false };
  const resolved = resolveNowStrict(raw, timeZone);
  if (!resolved.ok) return { ok: false, code: resolved.code || 'NOW_INVALID', message: resolved.message };
  return { ok: true, provided: true, ms: resolved.ms, iso: resolved.iso };
}

// pending TTL：固定 30s；仅服务端/测试依赖 deps.pendingTtlMs 可覆盖（resolveDeps 已收窄）；请求 input.pendingTtlMs 忽略。
function resolvePendingTtl(deps) {
  return deps && Number.isFinite(deps.pendingTtlMs) && deps.pendingTtlMs >= 0 ? deps.pendingTtlMs : PENDING_TTL_MS;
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
  if (text.startsWith('非默认时区')) return 'TIMEZONE_RECURRENCE_UNSUPPORTED';
  if (text === 'start 必填') return 'TIME_MISSING';
  if (text.startsWith('start')) return /必填/.test(text) ? 'TIME_MISSING' : 'TIME_INVALID';
  if (text === 'end 不得早于 start') return 'END_BEFORE_START';
  if (text.startsWith('end')) return 'TIME_INVALID';
  if (text.startsWith('allDay')) return 'ALL_DAY_INVALID';
  if (text.startsWith('timeZone')) return 'TIMEZONE_INVALID';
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

// 写后回读原子操作凭证：必须存在且 entityId / action / resultingVersion 与本操作预期一致；否则返回 UNKNOWN 原因。
// effect 表无 owner 列，但 operationId 来自本 owner 的账本记录（全局主键），读取本身不涉及跨 owner 泄漏。
function readAndVerifyEffect({ operationId, entityId, action, resultingVersion, deps }) {
  let effect;
  try { effect = deps.store.getScheduleOperationEffect(operationId); }
  catch (error) {
    return { ok: false, cause: 'READBACK_EFFECT_THREW', message: '写入后回读操作凭证异常，结果未知，不自动重试：' + errText(error) };
  }
  if (!isPlainObject(effect)) {
    return { ok: false, cause: 'READBACK_EFFECT_MISSING', message: '写入后回读未找到 operationId=' + operationId + ' 的原子凭证（effect），无法确认业务已提交，结果未知，不自动重试' };
  }
  if (effect.entityId !== entityId) {
    return { ok: false, cause: 'READBACK_EFFECT_MISMATCH', message: '原子凭证 entityId 与预期不一致（effect=' + String(effect.entityId) + '，expected=' + entityId + '），结果未知，不自动重试' };
  }
  if (effect.action !== action) {
    return { ok: false, cause: 'READBACK_EFFECT_MISMATCH', message: '原子凭证 action 与预期不一致（effect=' + String(effect.action) + '，expected=' + action + '），结果未知，不自动重试' };
  }
  if (Number(effect.resultingVersion) !== resultingVersion) {
    return { ok: false, cause: 'READBACK_EFFECT_MISMATCH', message: '原子凭证 resultingVersion 与预期不一致（effect=' + String(effect.resultingVersion) + '，expected=' + resultingVersion + '），结果未知，不自动重试' };
  }
  return { ok: true, effect };
}

// 读取一次操作账本记录（owner 限定）：status 即账本状态（pending/succeeded/failed/unknown/cancelled）；
// receipt = 成功回执（若有）；result = 落账的完整结果（成功响应或失败响应）；record = 账本原始记录（含 error/attempts/时间）；
// verification = 最新独立核实记录（tomorrow_operation_verifications）或 null（Phase 1.5A；不改变 ledger 的 status）。
// 无记录 / 非本 owner → NOT_FOUND 404。
// B3 + Phase 1.5A：读到 pending 且 updatedAt 已超过 TTL 时，与写路径同样收敛：completeOperation(unknown, OPERATION_EXPIRED) → 再读回，
//     返回 status:'unknown'（record.status='unknown'、errorCode='OPERATION_EXPIRED'）；未过期才返回 status:'pending'。
//     **TTL / 过期判断只用可信执行时钟（deps.clock / 旧 deps.now）**；input.now / input.referenceNow / input.pendingTtlMs 一律忽略，
//     既不能提前也不能延后 pending 过期，也不参与任何时间戳。
function operationView(record, verification = null) {
  const result = record.result === undefined ? null : record.result;
  const receipt = isPlainObject(result) && isPlainObject(result.receipt) ? result.receipt : null;
  return {
    ok: true,
    status: record.status,
    operationId: record.operationId,
    receipt,
    result,
    record,
    verification: verification === undefined ? null : verification,
  };
}

function readVerificationSafe(deps, actor, operationId) {
  try {
    const value = deps.ledger.getOperationVerification(actor, operationId);
    return { ok: true, verification: value === undefined ? null : value };
  } catch (error) {
    return { ok: false, error };
  }
}

export function getCalendarOperation(input = {}, depsOverride) {
  try {
    const deps = resolveDeps(input, depsOverride);
    if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
    if (!nonEmptyString(input.actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
    if (!nonEmptyString(input.operationId)) return failure('INVALID_INPUT', 'operationId 必填', 400, false);
    let record;
    try { record = deps.ledger.getOperation(input.actor, input.operationId); }
    catch (error) { return failure('STORAGE_ERROR', '读取操作账本失败：' + errText(error), 503, true); }
    if (!record) return failure('NOT_FOUND', '操作记录不存在或不属于当前账号', 404, false);
    let finalRecord = record;
    let logicalUnknown = false;
    if (isPlainObject(record) && record.status === 'pending') {
      // 可信执行时钟：只由 deps.clock（或旧 deps.now）决定；input.now / input.pendingTtlMs 不参与。
      const exec = sampleExecutionNow(deps);
      if (!exec.ok) return failure('STORAGE_ERROR', '可信执行时钟不可用：' + exec.message, 503, true);
      const ttlMs = resolvePendingTtl(deps);
      if (pendingAgeExpired(record, exec.ms, ttlMs)) {
        const nowIso = exec.iso;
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
        if (isPlainObject(latest) && latest.status !== 'pending') finalRecord = latest;
        else {
          // 账本未能落 unknown（仍 pending）：逻辑视图按过期 unknown 返回；原记录保留，后续调用会继续尝试收敛。
          finalRecord = isPlainObject(latest) ? latest : record;
          logicalUnknown = true;
        }
      }
    }
    const v = readVerificationSafe(deps, input.actor, input.operationId);
    if (!v.ok) return failure('STORAGE_ERROR', '读取核实记录失败：' + errText(v.error), 503, true);
    if (logicalUnknown) {
      return {
        ok: true,
        status: 'unknown',
        operationId: input.operationId,
        receipt: null,
        result: { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' },
        record: finalRecord,
        verification: v.verification,
      };
    }
    return operationView(finalRecord, v.verification);
  } catch (error) {
    return failure('STORAGE_ERROR', '读取操作账本出现未预期异常：' + errText(error), 503, true);
  }
}

// ---------------------------------------------------------------------------
// Phase 1.5A：UNKNOWN 核实（reconcileCalendarOperation）
// ---------------------------------------------------------------------------

function verificationSaveFailure(saved) {
  const code = saved && saved.code;
  if (code === 'not_found') return failure('NOT_FOUND', '操作记录不存在或不属于当前账号', 404, false);
  if (code === 'storage_busy') return failure('STORAGE_BUSY', '账本繁忙，核实记录未保存，请稍后重试', 503, true);
  return failure('STORAGE_ERROR', '核实记录保存失败：' + errText(saved && (saved.message || code)), 503, true);
}

function reconcileResultView({ record, verification, verdict }) {
  const result = record.result === undefined ? null : record.result;
  const receipt = isPlainObject(result) && isPlainObject(result.receipt) ? result.receipt : null;
  return {
    ok: true,
    status: record.status,
    operationId: record.operationId,
    verdict: verdict === undefined ? (verification ? verification.verdict : null) : verdict,
    receipt,
    result,
    verification: verification === undefined ? null : verification,
    record,
  };
}

// 只读业务 + 写独立核实记录（verification）；**绝不调用写 store / 不重试业务写 / 不改写 ledger 的 status/result/error**。
// 允许的写只有：① saveOperationVerification；② pending 超过 TTL 时与 getCalendarOperation 相同的 pending→unknown 收敛。
// 入参仅 { actor, operationId }（+ 可选 deps）；不读取 input.now / input.referenceNow / input.pendingTtlMs，
// 所有计龄与 verifiedAt 只用可信执行时钟 deps.clock（旧 deps.now 兼容）。
// 返回：
//   · 非 pending 且非 unknown：{ok:true,status,operationId,verdict,receipt,result,verification,record}（不产生新核实；已有 verification 原样返回或 null；verdict 取其 verdict 或 null）
//   · unknown（含过期 pending 收敛后）：同上，verdict = 最新核实结论；verification = 保存后的最新记录；record 保持 ledger unknown；
//       · 有 effect → confirmed_committed（entityId/resultingVersion/currentState/currentVersion/evidence；即使实体后改/后删/缺失仍 committed）
//       · 无 effect → confirmed_not_committed（entityId/resultingVersion/currentState/currentVersion = null；evidence.type='no_effect'）
//   · pending 未过期 → 固定 5 键失败 OPERATION_PENDING 409 retryable:true（不判 not_committed、不写核实）
//   · 无记录/非本 owner → NOT_FOUND 404；账本/凭证读失败、核实写入失败 → STORAGE_ERROR/STORAGE_BUSY 503（fail-closed，不凭读不到判 not_committed）
export function reconcileCalendarOperation(input = {}, depsOverride) {
  try {
    const deps = resolveDeps(input, depsOverride);
    if (!isPlainObject(input)) return failure('INVALID_INPUT', '入参必须是对象', 400, false);
    if (!nonEmptyString(input.actor)) return failure('INVALID_INPUT', 'actor 必填', 400, false);
    if (!nonEmptyString(input.operationId)) return failure('INVALID_INPUT', 'operationId 必填', 400, false);
    const actor = input.actor;
    const operationId = input.operationId;
    // 可信执行时钟：reconcile 不接受 input.now / pendingTtlMs 作为执行时钟或 TTL。
    const exec = sampleExecutionNow(deps);
    if (!exec.ok) return failure('STORAGE_ERROR', '可信执行时钟不可用：' + exec.message, 503, true);
    const ttlMs = resolvePendingTtl(deps);

    const readRecord = () => {
      try { return { ok: true, record: deps.ledger.getOperation(actor, operationId) }; }
      catch (error) { return { ok: false, error }; }
    };
    let led = readRecord();
    if (!led.ok) return failure('STORAGE_ERROR', '读取操作账本失败：' + errText(led.error), 503, true);
    let record = led.record;
    if (!record) return failure('NOT_FOUND', '操作记录不存在或不属于当前账号', 404, false);

    // pending：未过期不判 not_committed；已过期先按可信时钟收敛 pending→unknown（唯一允许的 ledger 写），再进入核实。
    if (isPlainObject(record) && record.status === 'pending') {
      if (!pendingAgeExpired(record, exec.ms, ttlMs)) {
        return failure('OPERATION_PENDING', '操作仍在进行或上次执行中断未收尾（未超过 TTL ' + ttlMs + 'ms）；未完成核实（不判 not_committed），请稍后重试', 409, true);
      }
      const message = pendingExpiredMessage(ttlMs);
      try {
        deps.ledger.completeOperation({
          actor,
          operationId,
          status: 'unknown',
          result: { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' },
          error: { code: 'OPERATION_EXPIRED', message },
          now: exec.iso,
        });
      } catch { /* 下面重读；仍 pending 则无法核实，fail-closed */ }
      led = readRecord();
      if (!led.ok) return failure('STORAGE_ERROR', '读取操作账本失败：' + errText(led.error), 503, true);
      record = led.record;
      if (!record) return failure('NOT_FOUND', '操作记录不存在或不属于当前账号', 404, false);
      if (record.status === 'pending') {
        // 过期 pending 收敛未成功：不能凭「读不到 unknown/effect」判 not_committed，也不改写任何东西。
        return failure('STORAGE_ERROR', 'pending 记录超过 TTL 但未能收敛为 unknown，未判 not_committed；请稍后重试', 503, true);
      }
    }

    // 非 unknown（succeeded / failed / cancelled）：不产生新核实，不读 effect 判断提交；已有 verification 原样返回或 null。
    if (record.status !== 'unknown') {
      const v = readVerificationSafe(deps, actor, operationId);
      if (!v.ok) return failure('STORAGE_ERROR', '读取核实记录失败：' + errText(v.error), 503, true);
      return reconcileResultView({ record, verification: v.verification });
    }

    // unknown：按原子凭证 effect 判定（只读 effect + 只读业务现状）；任何读失败都 fail-closed，不凭读不到判 not_committed。
    let effect;
    try { effect = deps.store.getScheduleOperationEffect(operationId); }
    catch (error) { return failure('STORAGE_ERROR', '读取原子操作凭证失败，未写核实：' + errText(error), 503, true); }

    let verdict;
    let entityId = null;
    let resultingVersion = null;
    let currentState = null;
    let currentVersion = null;
    let evidence;
    if (isPlainObject(effect)) {
      verdict = 'confirmed_committed';
      entityId = typeof effect.entityId === 'string' && effect.entityId ? effect.entityId : null;
      const effectVersion = Number(effect.resultingVersion);
      resultingVersion = Number.isSafeInteger(effectVersion) && effectVersion >= 0 ? effectVersion : null;
      // 实体现状只读：即使实体后来被改 / 被软删 / 已缺失 / 读失败，也只影响 currentState/currentVersion，不降级 verdict。
      let state = null;
      let stateReadError = null;
      if (entityId) {
        try { state = deps.store.scheduleEventState(actor, entityId); }
        catch (error) { stateReadError = errText(error); }
      }
      if (isPlainObject(state)) {
        currentState = typeof state.state === 'string' ? state.state : null;
        if (isPlainObject(state.event)) currentVersion = eventVersionOf(state.event);
      }
      const entityMissing = currentState === 'missing' || currentState === null;
      const currentChanged = currentVersion !== null && resultingVersion !== null && currentVersion !== resultingVersion;
      const note = entityMissing
        ? '原子凭证存在，证明该 operation 的业务写入已提交；当前实体缺失/状态不可读，不影响 confirmed_committed'
        : currentState === 'deleted' && !currentChanged
          ? '原子凭证存在；实体当前已软删（deleted，版本与 resultingVersion 相同），不影响 confirmed_committed'
          : currentChanged
            ? '原子凭证存在；实体后续已被修改/删除（resultingVersion≠currentVersion），不影响 confirmed_committed'
            : '原子凭证存在，当前实体 active 且版本与 resultingVersion 一致';
      evidence = {
        type: 'operation_effect',
        source: 'tomorrow_calendar_operation_effects',
        operationId,
        // 同时给出扁平字段（entityId/action/resultingVersion/createdAt）与嵌套 effect 快照，便于调用方/审计直接读取。
        entityId,
        action: effect.action ?? null,
        resultingVersion,
        createdAt: effect.createdAt ?? null,
        effect: {
          entityId: effect.entityId ?? null,
          action: effect.action ?? null,
          resultingVersion,
          createdAt: effect.createdAt ?? null,
        },
        currentState,
        currentVersion,
        currentChanged,
        entityMissing,
        ...(stateReadError ? { currentStateReadError: stateReadError } : {}),
        note,
      };
    } else {
      verdict = 'confirmed_not_committed';
      evidence = {
        type: 'no_effect',
        source: 'tomorrow_calendar_operation_effects',
        operationId,
        checkedAt: exec.iso,
        note: '截至 verifiedAt，该 operationId 在原子凭证表无记录（无 effect）；按同事务原子凭证语义判定该 operation 的业务写入未提交；不推断 legacy 写入，不自动重试',
      };
    }

    let saved;
    try {
      saved = deps.ledger.saveOperationVerification({
        actor,
        operationId,
        verdict,
        entityId,
        resultingVersion,
        currentState,
        currentVersion,
        verifiedAt: exec.iso,
        evidence,
      });
    } catch (error) {
      saved = { ok: false, code: 'exception', message: errText(error) };
    }
    if (!isPlainObject(saved) || saved.ok !== true || !isPlainObject(saved.record)) return verificationSaveFailure(saved);
    // 原始 ledger 的 unknown 终态保持不变（不调用 completeOperation succeeded/failed）；返回最新 verification 与 ledger 原记录。
    return reconcileResultView({ record, verification: saved.record, verdict });
  } catch (error) {
    return failure('STORAGE_ERROR', '核实操作出现未预期异常：' + errText(error), 503, true);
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
  // 双时钟：exec1 = 首次可信执行时钟（begin/初始业务校验）；input.now/referenceNow 只作业务参考（仅形状校验）。
  const exec1 = sampleExecutionNow(deps);
  if (!exec1.ok) return failure('STORAGE_ERROR', '可信执行时钟不可用：' + exec1.message, 503, true);
  const rawInput = input.input === undefined ? null : input.input;
  const tzCheck = validateTimeZoneStrict(input.timeZone, exec1.ms);
  if (!tzCheck.ok) return failure(tzCheck.code, tzCheck.message, 400, false);
  // Phase 1.5B 时区持久化：生效时区（缺省默认 Asia/Shanghai）既用于本次时间裁决，也随事件写入 time_zone 列。
  // 以顶层 input.timeZone 为准；同时容忍放在 input.timeZone 内（与 HTTP POST body 一致）。两处都提供且不一致 → INVALID_INPUT。
  const innerTzCandidate = isPlainObject(rawInput) && Object.hasOwn(rawInput, 'timeZone') ? rawInput.timeZone : undefined;
  if (innerTzCandidate !== undefined) {
    const innerTzCheck = validateTimeZoneStrict(innerTzCandidate, exec1.ms);
    if (!innerTzCheck.ok) return failure(innerTzCheck.code, innerTzCheck.message, 400, false);
  }
  const topTimeZoneProvided = typeof input.timeZone === 'string'
    ? input.timeZone.trim() !== ''
    : (input.timeZone !== undefined && input.timeZone !== null);
  const innerTimeZoneProvided = typeof innerTzCandidate === 'string'
    ? innerTzCandidate.trim() !== ''
    : (innerTzCandidate !== undefined && innerTzCandidate !== null);
  const topTimeZone = topTimeZoneProvided ? hashTimeZone(input.timeZone) : null;
  const innerTimeZone = innerTimeZoneProvided ? hashTimeZone(innerTzCandidate) : null;
  if (topTimeZoneProvided && innerTimeZoneProvided && topTimeZone !== innerTimeZone) {
    return failure('INVALID_INPUT', 'timeZone 冲突：input.timeZone（' + topTimeZone + '）与 input.input.timeZone（' + innerTimeZone + '）不一致；请只提供一处', 400, false);
  }
  const effectiveTimeZone = topTimeZoneProvided ? topTimeZone : (innerTimeZoneProvided ? innerTimeZone : DEFAULT_TIME_ZONE);
  const refCheck = resolveReferenceNow(input, input.timeZone);
  if (!refCheck.ok) return failure(refCheck.code, refCheck.message, 400, false);
  const pendingTtl = resolvePendingTtl(deps);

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
    nowIso: exec1.iso, nowMs: exec1.ms, ttlMs: pendingTtl, deps,
  });
  if (begun.done) return begun.result;

  // stampIso：写前用 exec1；提交前新鲜复核后切换为 exec2（可信）——账本 complete、回执、写入时间戳统一用它。
  let stampIso = exec1.iso;
  const fail = (code, message, opts = {}) => completeFailed({
    actor,
    operationId,
    failurePayload: failure(code, message, statusForCode(code), opts.retryable === true),
    nowIso: stampIso,
    deps,
  });
  const unknown = (causeCode, message) => completeUnknown({ actor, operationId, causeCode, message, nowIso: stampIso, deps });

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
    now: exec1.ms,
    timeZone: effectiveTimeZone,
  });
  if (!checked.ok) return fail(checked.code, checked.message);
  // 与 timeContract 契约一致的防御性二次确认：start 必须严格晚于 now（start === now 也拒绝）。
  // timeContract 已在 validateNewSchedule 内按「start <= now → TIME_IN_PAST」裁决；这里保留同口径守卫防止回归。
  if (checked.startMs <= exec1.ms) {
    return fail('TIME_IN_PAST', 'start 必须晚于当前时间（start <= now 视为过去）');
  }

  // 3) 【B1】create：最终全部 reminders 的 fireAt 都必须 > now（fireAt <= now 含等于 → REMINDER_FIRE_TIME_PAST）。
  //    新版 timeContract 已内嵌同样检查；这里再经 timeContract.validateReminderFireTimes（或同公式兜底）确认一次。
  const fireCheck = checkReminderFireTimes({ startMs: checked.startMs, reminders: checked.reminders, nowMs: exec1.ms });
  if (!fireCheck.ok) return fail(fireCheck.code, fireCheck.message);

  // 4) eventContract 只校验非时间字段（title/location/repeat/未知字段/来源字段）。
  //    喂给它的时间字段是 timeContract 已裁决的 ISO Z / 布尔 / 升序数字数组（剥离 startAt/endAt 别名），
  //    因此它不会重新解释原始时间、也不会滚动日期或引入宿主时区。
  const safeInput = { ...rawInput, start: checked.startIso, allDay: checked.allDay, reminders: checked.reminders, timeZone: effectiveTimeZone };
  delete safeInput.startAt;
  delete safeInput.endAt;
  if (checked.endIso === null) delete safeInput.end;
  else safeInput.end = checked.endIso;
  const normalized = normalizeEventInput(safeInput);
  if (!normalized.ok) {
    // eventContract 明确带 code（如 TIMEZONE_RECURRENCE_UNSUPPORTED）时优先使用；否则按消息映射既有码。
    return fail(typeof normalized.code === 'string' && normalized.code ? normalized.code : normalizeErrorToCode(normalized.message), normalized.message);
  }

  // 5) 落库值完全以 timeContract 的最终结果为准（与上面归一值一致）。
  const value = {
    ...normalized.value,
    start: checked.startIso,
    end: checked.endIso,
    allDay: checked.allDay,
    reminders: checked.reminders,
    timeZone: effectiveTimeZone,
  };

  // 6) 提交前新鲜可信时钟重校验（Phase 1.5A）：临写前再采一次 deps.clock；迟到执行（start/fireAt 已过）不得写入。
  const exec2 = sampleExecutionNow(deps);
  if (!exec2.ok) return fail('STORAGE_ERROR', '可信执行时钟不可用：' + exec2.message, { retryable: true });
  stampIso = exec2.iso;
  const fresh = timeContract.validateNewSchedule({
    start: rawStart,
    end: rawEnd,
    allDay: rawInput.allDay,
    reminders: remindersPrep.reminders,
    now: exec2.ms,
    timeZone: effectiveTimeZone,
  });
  if (!fresh.ok) return fail(fresh.code, fresh.message);
  if (fresh.startMs <= exec2.ms) return fail('TIME_IN_PAST', 'start 必须晚于当前时间（提交前可信时钟复核：start <= now 视为过去）');
  const freshFire = checkReminderFireTimes({ startMs: fresh.startMs, reminders: fresh.reminders, nowMs: exec2.ms });
  if (!freshFire.ok) return fail(freshFire.code, freshFire.message);
  // 以新鲜裁决后的最终值落库（正常与 checked 相同）。
  const writeValue = {
    ...value,
    start: fresh.startIso,
    end: fresh.endIso,
    allDay: fresh.allDay,
    reminders: fresh.reminders,
  };

  // 7) 写库（插入异常 → UNKNOWN，不重试）：同 SQL 写 provenance；060 触发器同事务写 effect。
  //    event created_at/updated_at = 可信 exec2.iso；operation = {id: operationId, action:'create'}。
  let inserted;
  try {
    inserted = deps.store.insertScheduleEvent(actor, writeValue, { now: exec2.iso, operation: { id: operationId, action: CALENDAR_ACTIONS.CREATE } });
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
  const badField = mismatchField(event, writeValue);
  if (badField) {
    return unknown('READBACK_MISMATCH', '新建日程回读字段与意图不一致（' + badField + '），结果未知，不自动重试');
  }
  // 8) 原子凭证回读：effect 必须存在且 entityId/action/resultingVersion 与本操作一致；否则 UNKNOWN（不谎报成功）。
  const effectCheck = readAndVerifyEffect({ operationId, entityId, action: CALENDAR_ACTIONS.CREATE, resultingVersion: 1, deps });
  if (!effectCheck.ok) return unknown(effectCheck.cause, effectCheck.message);

  // 9) 回执 + 落账 succeeded：receipt.at / ledger complete 的 now 均为可信 exec2.iso。
  const receipt = {
    operationId,
    action: CALENDAR_ACTIONS.CREATE,
    entityId,
    version: eventVersionOf(event),
    state: 'succeeded',
    at: exec2.iso,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    timeZone: event.timeZone,
    reminders: Array.isArray(event.reminders) ? event.reminders.slice() : [],
  };
  const payload = { ok: true, status: 'succeeded', receipt, event, replay: false };
  return completeSucceeded({ actor, operationId, payload, nowIso: exec2.iso, deps });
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
  // 双时钟（Phase 1.5A）：exec1 = 首次可信执行时钟；input.now/referenceNow 只作业务参考并仅做形状校验。
  const exec1 = sampleExecutionNow(deps);
  if (!exec1.ok) return failure('STORAGE_ERROR', '可信执行时钟不可用：' + exec1.message, 503, true);
  const tzCheck = validateTimeZoneStrict(input.timeZone, exec1.ms);
  if (!tzCheck.ok) return failure(tzCheck.code, tzCheck.message, 400, false);
  // Phase 1.5B：update 的 timeZone 以顶层 input.timeZone 为准；同时容忍放在 patch.timeZone（与 HTTP PATCH body 一致）。
  // 两者都提供且不一致 → INVALID_INPUT；非法值同样在写账本前拒绝（TIMEZONE_INVALID 400）。
  const prePatch = isPlainObject(input.patch) ? input.patch : null;
  const patchTzCandidate = prePatch && Object.hasOwn(prePatch, 'timeZone') ? prePatch.timeZone : undefined;
  if (patchTzCandidate !== undefined) {
    const patchTzCheck = validateTimeZoneStrict(patchTzCandidate, exec1.ms);
    if (!patchTzCheck.ok) return failure(patchTzCheck.code, patchTzCheck.message, 400, false);
  }
  const refCheck = resolveReferenceNow(input, input.timeZone);
  if (!refCheck.ok) return failure(refCheck.code, refCheck.message, 400, false);
  const pendingTtl = resolvePendingTtl(deps);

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
    nowIso: exec1.iso, nowMs: exec1.ms, ttlMs: pendingTtl, deps,
  });
  if (begun.done) return begun.result;

  let stampIso = exec1.iso;
  const fail = (code, message, opts = {}) => completeFailed({
    actor,
    operationId,
    failurePayload: failure(code, message, statusForCode(code), opts.retryable === true),
    nowIso: stampIso,
    deps,
  });
  const unknown = (causeCode, message) => completeUnknown({ actor, operationId, causeCode, message, nowIso: stampIso, deps });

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

  // Phase 1.5B 时区持久化：
  //   · input.timeZone 显式提供（非 undefined/null/空白）→ 校验通过后作为本次生效时区并按新时区校验时间、写 time_zone；
  //   · 未提供（或 null/空白）→ 沿用当前事件的 timeZone（旧行/缺列 eventView 已回落 Asia/Shanghai），而不是总用上海；
  //   · 换时区必须同时提供 start 或 allDay（否则 UTC 相同的 start 在新时区下墙上时间/全天语义未重新声明）→
  //     否则 TIMEZONE_CHANGE_REQUIRES_TIME（400，确定性失败，不改数据）。
  const currentTimeZone = eventTimeZoneOf(current.timeZone);
  const topTimeZoneProvided = typeof input.timeZone === 'string'
    ? input.timeZone.trim() !== ''
    : (input.timeZone !== undefined && input.timeZone !== null);
  // task-58：patch.timeZone 的 null/空白/未定义统一视为「未提供」（与顶层 input.timeZone 口径一致）；
  // 只有真正非空且非法的值才在写账本前报 TIMEZONE_INVALID（见上方 validateTimeZoneStrict）。
  const patchTimeZoneProvided = Object.hasOwn(rawPatch, 'timeZone') && (typeof rawPatch.timeZone === 'string'
    ? rawPatch.timeZone.trim() !== ''
    : (rawPatch.timeZone !== undefined && rawPatch.timeZone !== null));
  const topTimeZone = topTimeZoneProvided ? hashTimeZone(input.timeZone) : null;
  const patchTimeZone = patchTimeZoneProvided ? hashTimeZone(rawPatch.timeZone) : null;
  if (topTimeZoneProvided && patchTimeZoneProvided && topTimeZone !== patchTimeZone) {
    return fail('INVALID_INPUT', 'timeZone 冲突：input.timeZone（' + topTimeZone + '）与 patch.timeZone（' + patchTimeZone + '）不一致；请只提供一处');
  }
  const timeZoneProvided = topTimeZoneProvided || patchTimeZoneProvided;
  const effectiveTimeZone = timeZoneProvided ? (topTimeZoneProvided ? topTimeZone : patchTimeZone) : currentTimeZone;
  // task-59（B2）：换时区必须重述时间——提供 start，或 allDay 值发生真实变化（true→false / false→true）。
  // 提交与当前相同的 allDay（current=false 时提交 {allDay:false}）不算语义变化 → 仍 TIMEZONE_CHANGE_REQUIRES_TIME。
  const currentAllDay = current.allDay === true;
  const allDayValueChanged = hasAllDay && typeof rawPatch.allDay === 'boolean' && rawPatch.allDay !== currentAllDay;
  if (timeZoneProvided && effectiveTimeZone !== currentTimeZone && !(hasStart || allDayValueChanged)) {
    return fail('TIMEZONE_CHANGE_REQUIRES_TIME',
      '更改时区必须同时提供 start 或实际改变 allDay（当前 allDay=' + currentAllDay + '；仅提交与当前相同的 allDay 值不算）；仅改 title/location/repeat/reminders 请沿用当前事件时区 ' + currentTimeZone);
  }

  // 3) 【B2】timeContract 对【原始】patch 时间字段与 existing 合并后的最终态裁决（唯一时间裁决）：
  //    · 非法日历日期（2027-02-30T09:00 等）/斜杠等非契约格式 → TIME_INVALID（绝不滚动/不按宿主 TZ 解析）；
  //    · 小数秒按 timeContract 契约在 timeZone 内确定性解析；
  //    · America/New_York 等非默认时区的 naive / 纯日期 / allDay / now 一致（existing 是 Z ISO，解析无歧义）；
  //    · patch 带 start 且新 start<=now → TIME_IN_PAST；仅 title/location/repeat/end 的过期事件不受影响。
  const checked = timeContract.validateSchedulePatch({
    patch: timePatch,
    existing: current,
    now: exec1.ms,
    timeZone: effectiveTimeZone,
  });
  if (!checked.ok) return fail(checked.code, checked.message);

  // 3b) 【B1】与 timeContract 内嵌规则一致的防御性二次确认（validateSchedulePatch 已按 hasStart||hasReminders||hasAllDay 裁决；
  //     这里再经 timeContract.validateReminderFireTimes 确认一次，不改变语义）：
  //     · patch 带 start 且 checked.startMs <= nowMs → TIME_IN_PAST；
  //     · patch 触及 start/startAt/reminders/allDay 时，合并最终态的每个 fireAt 必须 > now → REMINDER_FIRE_TIME_PAST。
  //       （仅 title/location/repeat/end 的过期事件不触发；最终 reminders 为空 → 无 fireAt → 通过。）
  const touchedFire = hasStart || hasReminders || hasAllDay;
  if (hasStart && checked.startMs <= exec1.ms) {
    return fail('TIME_IN_PAST', 'start 必须晚于当前时间（start <= now 视为过去）');
  }
  if (touchedFire) {
    const fireCheck = checkReminderFireTimes({ startMs: checked.startMs, reminders: checked.reminders, nowMs: exec1.ms });
    if (!fireCheck.ok) return fail(fireCheck.code, fireCheck.message);
  }

  // 4) eventContract 只校验非时间字段（title/location/repeat/未知字段/空 patch）。喂给它的时间字段是 timeContract
  //    已裁决的 ISO Z / 布尔 / 升序数字数组（剥离 startAt/endAt），它不再重解析原始时间，不会滚动日期或受宿主 TZ 影响。
  const safePatch = { ...rawPatch };
  delete safePatch.startAt;
  delete safePatch.endAt;
  // task-58：patch.timeZone 为 null/空白/未定义 → 视为未提供并从 safePatch 剔除（避免 normalizeEventPatch 拒绝 null/空白，
  // 也避免被当成换时区/写回时区）。真正非法非空值已在上方被 TIMEZONE_INVALID 拒绝。
  if (!patchTimeZoneProvided) delete safePatch.timeZone;
  if (hasStart) safePatch.start = checked.patch.start; else delete safePatch.start;
  if (hasEnd) safePatch.end = checked.patch.end === undefined ? null : checked.patch.end; else delete safePatch.end;
  if (hasAllDay) safePatch.allDay = checked.patch.allDay; else delete safePatch.allDay;
  if (hasReminders) safePatch.reminders = checked.patch.reminders; else delete safePatch.reminders;
  const normalized = normalizeEventPatch(safePatch);
  if (!normalized.ok) {
    return fail(typeof normalized.code === 'string' && normalized.code ? normalized.code : normalizeErrorToCode(normalized.message), normalized.message);
  }
  // task-59（B3）：非默认时区只支持非重复日程（rrule 展开/dayKey/range 仍以 Asia/Shanghai 为日历口径）。
  // 以合并最终态校验：最终 timeZone 非默认且最终 repeat 非空 → TIMEZONE_RECURRENCE_UNSUPPORTED 400 零写；
  // 旧的非默认重复事件同样冻结，必须先清空 repeat（或按换时区规则显式改回 Asia/Shanghai）解除组合后才能继续更新。
  const normalizedRepeat = Object.hasOwn(normalized.patch, 'repeat') ? normalized.patch.repeat : (current.repeat || null);
  if (effectiveTimeZone !== DEFAULT_TIME_ZONE && normalizedRepeat) {
    return fail('TIMEZONE_RECURRENCE_UNSUPPORTED',
      '非默认时区仅支持非重复日程：timeZone=' + effectiveTimeZone + ' 不支持 repeat=' + normalizedRepeat + '；range/dayKey/重复展开以 Asia/Shanghai 为日历口径，请改用 Asia/Shanghai 或清空 repeat');
  }

  // 5) 仅保留可落库的已验证字段：时间字段取 timeContract 归一值（start/end/allDay/reminders），
  //    title/location/repeat 取 eventContract 归一值；startMs/endMs 不入库。
  const finalPatch = {};
  for (const key of STORED_FIELDS) {
    if (key === 'title' || key === 'location' || key === 'repeat') {
      if (Object.hasOwn(normalized.patch, key) && normalized.patch[key] !== undefined) finalPatch[key] = normalized.patch[key];
    } else if (key === 'timeZone') {
      // 仅显式提供 timeZone 时写列（未提供沿用当前事件时区，不重写该列）。
      if (timeZoneProvided) finalPatch.timeZone = effectiveTimeZone;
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

  // 6b) 提交前新鲜可信时钟重校验（Phase 1.5A）：临写前再采一次 deps.clock；迟到执行（patch 涉及的时间已过）不得写入。
  //     仅当 patch 触及 start/startAt/reminders/allDay 时 timeContract.validateSchedulePatch 才会重验 start/fireAt；
  //     仅 title/location/repeat/end 的过期事件仍允许（不触发任何时间校验），与既有语义一致。
  const exec2 = sampleExecutionNow(deps);
  if (!exec2.ok) return fail('STORAGE_ERROR', '可信执行时钟不可用：' + exec2.message, { retryable: true });
  stampIso = exec2.iso;
  const fresh = timeContract.validateSchedulePatch({
    patch: timePatch,
    existing: current,
    now: exec2.ms,
    timeZone: effectiveTimeZone,
  });
  if (!fresh.ok) return fail(fresh.code, fresh.message);
  if (hasStart && fresh.startMs <= exec2.ms) {
    return fail('TIME_IN_PAST', 'start 必须晚于当前时间（提交前可信时钟复核：start <= now 视为过去）');
  }
  if (touchedFire) {
    const freshFire = checkReminderFireTimes({ startMs: fresh.startMs, reminders: fresh.reminders, nowMs: exec2.ms });
    if (!freshFire.ok) return fail(freshFire.code, freshFire.message);
  }
  // 以新鲜裁决后的最终值落库（正常与 checked 相同）。
  const writePatch = {};
  for (const key of STORED_FIELDS) {
    if (key === 'title' || key === 'location' || key === 'repeat') {
      if (Object.hasOwn(normalized.patch, key) && normalized.patch[key] !== undefined) writePatch[key] = normalized.patch[key];
    } else if (key === 'timeZone') {
      if (timeZoneProvided) writePatch.timeZone = effectiveTimeZone;
    } else if (Object.hasOwn(fresh.patch, key) && fresh.patch[key] !== undefined) {
      writePatch[key] = fresh.patch[key];
    }
  }

  // 7) 原子 CAS 写入（eventStore 在写事务内再次比对 expectedVersion）：
  //    同一条 UPDATE 显式 SET operation_id + operation_action='update'（060 触发器据此写 effect）；
  //    event updated_at = 可信 exec2.iso；operation = {id: operationId, action:'update'}。
  let result;
  try {
    result = deps.store.updateScheduleEvent(actor, id, writePatch, {
      now: exec2.iso,
      expectedVersion,
      operation: { id: operationId, action: CALENDAR_ACTIONS.UPDATE },
    });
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
    if (result.code === 'time_zone_unavailable') return fail('TIMEZONE_UNAVAILABLE', '当前存储缺少 time_zone 列（061 未迁移），无法安全写入时区', { retryable: false });
    if (result.code === 'invalid_time_zone') return fail('TIMEZONE_INVALID', '时区非法，无法写入');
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
  const badField = mismatchField(event, writePatch);
  if (badField) {
    return unknown('READBACK_MISMATCH', '更新后回读字段与意图不一致（' + badField + '），结果未知，不自动重试');
  }
  // 原子凭证回读：effect 必须存在且 entityId=id / action='update' / resultingVersion=expectedVersion+1；否则 UNKNOWN。
  const effectCheck = readAndVerifyEffect({
    operationId, entityId: id, action: CALENDAR_ACTIONS.UPDATE, resultingVersion: expectedNextVersion, deps,
  });
  if (!effectCheck.ok) return unknown(effectCheck.cause, effectCheck.message);

  // 8) 回执 + 落账 succeeded：receipt.at / ledger complete 的 now 均为可信 exec2.iso。
  const receipt = {
    operationId,
    action: CALENDAR_ACTIONS.UPDATE,
    entityId: id,
    version: eventVersionOf(event),
    state: 'succeeded',
    at: exec2.iso,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    timeZone: event.timeZone,
    reminders: Array.isArray(event.reminders) ? event.reminders.slice() : [],
    changedFields,
  };
  const payload = { ok: true, status: 'succeeded', receipt, event, replay: false };
  return completeSucceeded({ actor, operationId, payload, nowIso: exec2.iso, deps });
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
  // 双时钟（Phase 1.5A）：exec1 = 首次可信执行时钟；input.now/referenceNow 只作业务参考并仅做形状校验。
  const exec1 = sampleExecutionNow(deps);
  if (!exec1.ok) return failure('STORAGE_ERROR', '可信执行时钟不可用：' + exec1.message, 503, true);
  const tzCheck = validateTimeZoneStrict(input.timeZone, exec1.ms);
  if (!tzCheck.ok) return failure(tzCheck.code, tzCheck.message, 400, false);
  const refCheck = resolveReferenceNow(input, input.timeZone);
  if (!refCheck.ok) return failure(refCheck.code, refCheck.message, 400, false);
  const pendingTtl = resolvePendingTtl(deps);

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
    nowIso: exec1.iso, nowMs: exec1.ms, ttlMs: pendingTtl, deps,
  });
  if (begun.done) return begun.result;

  let stampIso = exec1.iso;
  const fail = (code, message, opts = {}) => completeFailed({
    actor,
    operationId,
    failurePayload: failure(code, message, statusForCode(code), opts.retryable === true),
    nowIso: stampIso,
    deps,
  });
  const unknown = (causeCode, message) => completeUnknown({ actor, operationId, causeCode, message, nowIso: stampIso, deps });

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

  // 2b) 提交前新鲜可信时钟（Phase 1.5A）：取消没有 start/fireAt 合法性约束，但写库/回执/账本统一用新鲜 exec2.iso。
  const exec2 = sampleExecutionNow(deps);
  if (!exec2.ok) return fail('STORAGE_ERROR', '可信执行时钟不可用：' + exec2.message, { retryable: true });
  stampIso = exec2.iso;

  // 3) 原子 CAS 软删（eventStore 在写事务内再次比对 expectedVersion）：
  //    同一条 UPDATE 显式 SET deleted_at + updated_at + version + operation_id + operation_action='cancel'（060 触发器写 effect）。
  let result;
  try {
    result = deps.store.softDeleteScheduleEvent(actor, id, {
      now: exec2.iso,
      expectedVersion,
      operation: { id: operationId, action: CALENDAR_ACTIONS.CANCEL },
    });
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
  // 原子凭证回读：effect 必须存在且 entityId=id / action='cancel' / resultingVersion=expectedVersion+1；否则 UNKNOWN。
  const effectCheck = readAndVerifyEffect({
    operationId, entityId: id, action: CALENDAR_ACTIONS.CANCEL, resultingVersion: expectedNextVersion, deps,
  });
  if (!effectCheck.ok) return unknown(effectCheck.cause, effectCheck.message);

  // 5) 回执 + 落账 succeeded（cancel 不返回 event：实体已软删；回执带 deletedAt 与最终版本；at/now = 可信 exec2.iso）。
  const receipt = {
    operationId,
    action: CALENDAR_ACTIONS.CANCEL,
    entityId: id,
    version: eventVersionOf(deletedEvent),
    state: 'succeeded',
    at: exec2.iso,
    title: deletedEvent.title,
    deletedAt: state.deletedAt || exec2.iso,
  };
  const payload = { ok: true, status: 'succeeded', receipt, replay: false };
  return completeSucceeded({ actor, operationId, payload, nowIso: exec2.iso, deps });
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
  // Phase 1.5A：批级执行时间戳 / 各单项 TTL 只用可信执行时钟（deps.clock）；顶层 now/referenceNow 仅作业务参考并做形状校验。
  const clockProbe = sampleExecutionNow(deps);
  if (!clockProbe.ok) return failure('STORAGE_ERROR', '可信执行时钟不可用：' + clockProbe.message, 503, true);
  const tzCheck = validateTimeZoneStrict(input.timeZone, clockProbe.ms);
  if (!tzCheck.ok) return failure(tzCheck.code, tzCheck.message, 400, false);
  const topReference = input.referenceNow !== undefined ? input.referenceNow : input.now;
  if (topReference !== undefined) {
    const refCheck = resolveNowStrict(topReference, input.timeZone);
    if (!refCheck.ok) return failure(refCheck.code || 'NOW_INVALID', refCheck.message, 400, false);
  }

  const batchOperationId = nonEmptyString(input.operationId) ? input.operationId : null;
  const batchKeyPrefix = nonEmptyString(input.idempotencyKey) ? input.idempotencyKey : null;
  // 仅顶层 idempotencyKey 派生 operationId 时使用的 actor-scoped 前缀（B4；同 owner 同 key 稳定，不同 owner 不同）。
  const derivedOperationPrefix = batchKeyPrefix ? actorScopedBatchOperationPrefix(actor, batchKeyPrefix) : null;
  const batchTimeZone = input.timeZone;
  // Phase 1.5B（复审修订 B1）：预扫描整批动作 → 稳定 token（内容 + 规范化显式项级键；无 occurrence、与下标无关）。
  const { plans: itemPlans, groups: identityGroups } = planBatchItemIdentities(input.actions, batchTimeZone);
  // 批预检：若存在 identity 完全相同的重复项（同内容且同显式项级键/都无键），整批拒绝并返回 DUPLICATE_ITEM_IDENTITY；
  // 不执行任何项、不写业务/账本/effect。要求调用方为重复的同内容动作分别提供不同的项级 operationId 或 idempotencyKey。
  const duplicateGroups = [];
  for (const indices of identityGroups.values()) {
    if (indices.length > 1) duplicateGroups.push(indices);
  }
  if (duplicateGroups.length > 0) {
    const dupLabels = duplicateGroups.map((indices) => indices.map((i) => 'actions[' + i + ']').join('、')).join('；');
    const dupMessage = '批内存在身份完全相同的重复项（同内容且同显式项级 operationId/idempotencyKey，或均未提供项级键）：'
      + dupLabels + '；整批未执行（零业务写/零账本写）；请为重复的同内容动作分别提供不同的项级 operationId 或 idempotencyKey 后重试';
    const dupItems = [];
    const dupOperationIds = [];
    for (let index = 0; index < input.actions.length; index += 1) {
      const rawAction = input.actions[index];
      const plan = itemPlans[index];
      const ownOperationId = plan ? plan.ownOperationId : (isPlainObject(rawAction) ? normalizeOwnItemKey(rawAction.operationId) : null);
      const ownKey = plan ? plan.ownKey : (isPlainObject(rawAction) ? normalizeOwnItemKey(rawAction.idempotencyKey) : null);
      const { itemOperationId } = deriveBatchItemKeys({
        ownOperationId, ownKey, token: plan ? plan.token : null, batchOperationId, derivedOperationPrefix, batchKeyPrefix,
      });
      dupOperationIds.push(itemOperationId || null);
      const group = duplicateGroups.find((indices) => indices.includes(index));
      const itemMessage = group
        ? '本项与 ' + group.filter((i) => i !== index).map((i) => 'actions[' + i + ']').join('、')
          + ' 身份完全相同（同内容且同显式项级键/均未给键）；重复动作须分别提供不同的项级 operationId 或 idempotencyKey；整批未执行'
        : '整批因其他项重复身份被拒绝，本项未执行；请为重复的同内容动作分别提供不同的项级 operationId 或 idempotencyKey 后重试';
      dupItems.push(failure('DUPLICATE_ITEM_IDENTITY', itemMessage, 400, false));
    }
    const dupReceiptItems = dupItems.map((item, i) => ({
      ok: false,
      operationId: dupOperationIds[i] || null,
      code: item.code,
      message: item.message,
      status: item.status,
      retryable: item.retryable === true,
    }));
    const dupReceipt = {
      operationId: batchOperationId,
      action: 'execute',
      entityId: null,
      version: null,
      state: 'failed',
      at: clockProbe.iso,
      partial: false,
      total: dupItems.length,
      succeeded: 0,
      failed: dupItems.length,
      unknown: 0,
      items: dupReceiptItems,
    };
    return { ok: false, status: 'failed', code: 'DUPLICATE_ITEM_IDENTITY', message: dupMessage, retryable: false, receipt: dupReceipt, items: dupItems, replay: false };
  }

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
        // Phase 1.5B（复审修订 B1）批级键派生：项自带键最高优先；无项级键/仅缺一个时用稳定 token（identity 含 ownOperationId/ownKey，非 index、无 occurrence）：
        //   · 显式顶层 operationId → `${opId}:${token}`；无顶层 key 时 itemKey → `${itemOperationId}:key`；
        //   · 仅顶层 idempotencyKey → opId = `op-${sha256(actor+'\0'+key).slice(0,32)}:${token}`（混入 actor 隔离，不同 owner 不撞全局主键）；
        //     itemKey（owner 级 UNIQUE）= `${顶层key}:${token}`；
        //   · 顶层 opId 与 key 同时存在 → opId `${opId}:${token}`、itemKey `${key}:${token}`；
        //   · 显式项级 operationId / idempotencyKey 各自最高优先；仅给一个键时另一个由 token 稳定派生（token 已含 ownOperationId/ownKey）。
        // 不同内容/显式键/顺序变化不改变未变项身份；重复身份已在批预检整批拒绝（不会走到这里）。
        const planToken = itemPlans[index] && typeof itemPlans[index].token === 'string' ? itemPlans[index].token : null;
        const derivedKeys = deriveBatchItemKeys({ ownOperationId, ownKey, token: planToken, batchOperationId, derivedOperationPrefix, batchKeyPrefix });
        itemOperationId = derivedKeys.itemOperationId;
        const itemKey = derivedKeys.itemKey;
        if (!itemOperationId || !itemKey) {
          itemOperationId = itemOperationId || null;
          itemResult = batchItemFailure(index, 'INVALID_INPUT', '缺少 operationId/idempotencyKey（每项必须有独立幂等身份）');
        } else if (actionKind !== CALENDAR_ACTIONS.CREATE && actionKind !== CALENDAR_ACTIONS.UPDATE && actionKind !== CALENDAR_ACTIONS.CANCEL) {
          itemResult = batchItemFailure(index, 'INVALID_INPUT', '不支持的动作：' + String(rawAction.action) + '（仅支持 create/update/cancel）');
        } else {
          // 项级业务参考（referenceNow 优先，兼容 now）；缺省沿用顶层参考；都没有则不传（单项不做参考形状校验）。
          // 它绝不参与 TTL / 账本 / 时间戳 / start-fireAt 合法性（那些只用 deps.clock）。
          const itemRef = rawAction.referenceNow !== undefined
            ? rawAction.referenceNow
            : (rawAction.now !== undefined ? rawAction.now : topReference);
          const itemTimeZone = rawAction.timeZone !== undefined ? rawAction.timeZone : batchTimeZone;
          const common = {
            actor,
            operationId: itemOperationId,
            idempotencyKey: itemKey,
            timeZone: itemTimeZone,
            ...(itemRef !== undefined ? { referenceNow: itemRef } : {}),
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
    at: clockProbe.iso,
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
    ? '批量执行中有 ' + unknownCount + ' 项结果未知（未自动重试），成功 ' + okCount + ' 项已保留，已知失败 ' + failedKnown + ' 项；请先逐项对账，勿整批重试新键；重试时保留同一顶层 key，仅处理失败项，已成功项会按内容自动回放（不重复执行）；重复同内容动作须为每项提供不同的项级 operationId 或 idempotencyKey'
    : (status === 'partial'
      ? '部分成功：成功 ' + okCount + ' 项已保留，失败 ' + failedKnown + ' 项未生效；请保留同一顶层 key，仅修正失败项后重试（已成功项按内容自动回放，不会重复执行）；重复同内容动作须为每项提供不同的项级 operationId 或 idempotencyKey'
      : '全部失败：' + failedKnown + ' 项均未生效；可保留同一顶层 key，修正失败项后重试；重复同内容动作须为每项提供不同的项级 operationId 或 idempotencyKey');
  // 批量非全成功：失败信封字段 + 逐项 items/receipt（部分成功必须逐项可核对，不能只给一个聚合布尔）。
  return { ok: false, status, code, message, retryable: false, receipt, items, replay };
}
