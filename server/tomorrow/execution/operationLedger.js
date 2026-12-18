// Phase 1 持久化执行账本（operationLedger，2026-12-17，phase0-1-stability）。
// 一次带外部副作用的操作一行（tomorrow_operation_ledger，migration 058）。
// 职责（L3 存储层）：只做账本持久化与状态机裁决；不执行副作用、不做 HTTP 语义、不调模型。
//
// Phase 1.5A 追加（migration 060）：
//   · 原子操作凭证表 tomorrow_calendar_operation_effects：由 tomorrow_schedule_events 上的 AFTER INSERT /
//     AFTER UPDATE OF operation_id 触发器在业务写同一语句/同一事务内生成（见 060 迁移）；本模块不写 effect，
//     只读账本与核实记录。
//   · 独立核实记录 tomorrow_operation_verifications：getOperationVerification / saveOperationVerification。
//     核实与账本分离：保存核实不修改 ledger 的 status/result/error（unknown 仍保持 unknown，可独立核实为
//     confirmed_committed / confirmed_not_committed；同一 operation 重复保存覆盖为最新核实）。
//
// 状态机：pending → succeeded | failed | unknown | cancelled；终态不可再改。
//   · 重复提交「相同终态」→ 幂等，返回原记录（新 result/error/now 一律忽略，DB 不写）；
//   · 对终态提交「不同终态」→ {ok:false, code:'terminal_conflict', currentStatus, record}，DB 不写；
//   · unknown 是终态：保持 unknown，不自动重试、不回退 pending、不被后续成功/失败覆盖。
// 幂等键：UNIQUE(owner_id, idempotency_key)；id（operationId）为全局主键。
//   · 同 owner 同 key 同 hash 同 operationId 且 kind 相同 → replay（零写入，attempts/updatedAt 不变）；
//   · 同 key 不同 hash，或不同 operationId 复用同 key → idempotency_conflict；
//   · 同 operationId 不同内容（不同 key / 不同 kind；或跨 owner 复用同一 id）→ operation_conflict；
//   · 不同 owner 可用同一个 idempotency_key，各自独立；跨 owner 读写一律不可见（读回 null / 完成报 not_found）。
// 连接：只经 server/store/sqlite.js#ensureSqlite 取主库连接（WAL + busy_timeout + 自动迁移 058–060）；
//   本模块不缓存连接/语句、不持有模块级可变状态，测试可关闭并删除 globalThis.__todaySqlite 后重开
//   （sqlite.js 会发现新连接并重跑幂等 ensure），因此不会跨测试污染数据目录。
//
// 公开 API（精确签名）：
//   beginOperation({actor, operationId, idempotencyKey, kind, requestHash, now?})
//     → {ok:true, status:'started'|'replay', record} | {ok:false, code, message?}
//   completeOperation({actor, operationId, status, result?, error?, now?})
//     → {ok:true, record} | {ok:false, code, message?, currentStatus?, record?}
//   getOperation(actor, operationId) → record | null
//   findOperationByIdempotency(actor, idempotencyKey) → record | null
//   getOperationVerification(actor, operationId) → verificationRecord | null
//   saveOperationVerification({actor, operationId, verdict, entityId?, resultingVersion?, currentState?,
//                              currentVersion?, verifiedAt, evidence?})
//     → {ok:true, record: verificationRecord} | {ok:false, code}
// record = {
//   id, operationId, actor, ownerId, idempotencyKey, kind, requestHash, status,
//   result (已解析 JSON，缺失为 null), errorCode, errorMessage,
//   error: {code, message} | null, attempts, createdAt, updatedAt
// }
// verificationRecord = {
//   id, operationId, actor, ownerId, verdict, entityId, resultingVersion, currentState,
//   currentVersion, verifiedAt, evidence (已解析 JSON，缺失为 null)
// }
// 核实约定：verdict ∈ confirmed_committed | confirmed_not_committed；必须先在本 owner 的账本中有该 operation
//   （否则 not_found，不泄漏其他 owner）；verifiedAt 必填，接受 ISO 字符串 / epoch 毫秒 / Date，归一为 ISO；
//   entityId/resultingVersion/currentState/currentVersion 可空；evidence 必须可 JSON 序列化（省略/null → null）。
//   核实写接口失败返回 {ok:false, code}（invalid_* / not_found / storage_busy / storage_error）；
//   getOperationVerification 无记录/非本 owner/入参非法 → null，存储故障或 evidence_json 损坏则抛出（fail-closed）。
// 约定：actor / operationId / idempotencyKey / kind / requestHash 必须是非空字符串（原样保存，不 trim 后落库）；
//   now 可省略（默认当前时间），接受 ISO 字符串 / epoch 毫秒 / Date，统一归一为 toISOString()。
//   读接口遇到存储故障会抛出（fail-closed：不把“读不到”伪装成“没有记录”）；仅“无记录 / 入参非法 / 非本 owner”返回 null。
import { ensureSqlite } from '../../store/sqlite.js';

export const OPERATION_LEDGER_TABLE = 'tomorrow_operation_ledger';
export const OPERATION_EFFECTS_TABLE = 'tomorrow_calendar_operation_effects';
export const OPERATION_VERIFICATIONS_TABLE = 'tomorrow_operation_verifications';
export const OPERATION_STATUSES = Object.freeze(['pending', 'succeeded', 'failed', 'unknown', 'cancelled']);
export const TERMINAL_OPERATION_STATUSES = Object.freeze(['succeeded', 'failed', 'unknown', 'cancelled']);
export const OPERATION_VERIFICATION_VERDICTS = Object.freeze(['confirmed_committed', 'confirmed_not_committed']);

const TABLE = OPERATION_LEDGER_TABLE;
const COLUMNS = 'id, owner_id, idempotency_key, kind, request_hash, status, result_json, error_code, error_message, attempts, created_at, updated_at';
const TERMINAL_STATUSES = new Set(TERMINAL_OPERATION_STATUSES);
const VERIFICATION_TABLE = OPERATION_VERIFICATIONS_TABLE;
const VERIFICATION_COLUMNS = 'operation_id, owner_id, verdict, entity_id, resulting_version, current_state, current_version, verified_at, evidence_json';
const VERIFICATION_VERDICTS = new Set(OPERATION_VERIFICATION_VERDICTS);

// BUSY 处理：sqlite.js 已设 PRAGMA busy_timeout=3000；这里再加有界重试（最多 3 次尝试），
// 仍 BUSY 则返回结构化 {ok:false, code:'storage_busy'}，不向调用方抛原始 SQLite 异常、不留半写。
const BUSY_MAX_ATTEMPTS = 3;
const BUSY_RETRY_DELAY_MS = 20;

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function normalizeNow(now) {
  if (now === undefined || now === null) return new Date().toISOString();
  let ms;
  if (now instanceof Date) ms = now.getTime();
  else if (typeof now === 'number') ms = now;
  else if (typeof now === 'string' && now.trim()) ms = Date.parse(now);
  else return null;
  if (!Number.isFinite(ms)) return null;
  try { return new Date(ms).toISOString(); } catch { return null; }
}

// 核实时间：必填；ISO 字符串 / epoch 毫秒 / Date 均可解析，统一归一为 ISO；缺失/非法返回 null。
function normalizeInstant(value) {
  if (value === undefined || value === null) return null;
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string' && value.trim()) ms = Date.parse(value);
  else return null;
  if (!Number.isFinite(ms)) return null;
  try { return new Date(ms).toISOString(); } catch { return null; }
}

function normalizeOptionalText(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || value.trim().length === 0) return { ok: false };
  return { ok: true, value };
}

function normalizeOptionalVersion(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return { ok: false };
  return { ok: true, value };
}

// 结果必须可 JSON 序列化：按标准 JSON.stringify 语义（Date 走 toJSON、对象里的 undefined 被省略），
// 但拒绝会静默失真的值（NaN/Infinity → null、BigInt/函数/symbol）以及循环引用/抛错的 getter。
export function serializeOperationResult(result) {
  if (result === undefined || result === null) return { ok: true, json: null };
  try {
    const json = JSON.stringify(result, (key, value) => {
      const type = typeof value;
      if (type === 'number' && !Number.isFinite(value)) throw new TypeError('non_finite_number');
      if (type === 'bigint' || type === 'function' || type === 'symbol') throw new TypeError('non_json_value');
      // 装箱原始值（new Number(NaN) 等）在 replacer 之后才拆箱，可能把 NaN 静默写成 null；一律拒绝。
      if (value instanceof Number || value instanceof String || value instanceof Boolean) throw new TypeError('boxed_primitive');
      return value;
    });
    if (typeof json !== 'string') return { ok: false };
    return { ok: true, json };
  } catch {
    return { ok: false };
  }
}

function normalizeError(error) {
  if (error === undefined || error === null) return { ok: true, code: null, message: null };
  if (typeof error === 'string') return { ok: true, code: error.trim() ? error : null, message: null };
  if (typeof error !== 'object' || Array.isArray(error)) return { ok: false };
  let code = null;
  let message = null;
  try {
    if (error.code !== undefined && error.code !== null) {
      if (typeof error.code !== 'string' && typeof error.code !== 'number') return { ok: false };
      const text = String(error.code);
      code = text.trim() ? text : null;
    }
    if (error.message !== undefined && error.message !== null) {
      if (typeof error.message === 'string') message = error.message;
      else if (typeof error.message === 'number' || typeof error.message === 'boolean') message = String(error.message);
      else return { ok: false };
    }
  } catch {
    return { ok: false };
  }
  return { ok: true, code, message };
}

function mapRow(row) {
  if (!row) return null;
  let result = null;
  if (row.result_json !== null && row.result_json !== undefined) {
    try { result = JSON.parse(row.result_json); } catch { throw new Error('operation_ledger_corrupt_result'); }
  }
  const errorCode = row.error_code ?? null;
  const errorMessage = row.error_message ?? null;
  return {
    id: row.id,
    operationId: row.id,
    actor: row.owner_id,
    ownerId: row.owner_id,
    idempotencyKey: row.idempotency_key,
    kind: row.kind,
    requestHash: row.request_hash,
    status: row.status,
    result,
    errorCode,
    errorMessage,
    error: errorCode !== null || errorMessage !== null ? { code: errorCode, message: errorMessage } : null,
    attempts: Number(row.attempts),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapVerificationRow(row) {
  if (!row) return null;
  let evidence = null;
  if (row.evidence_json !== null && row.evidence_json !== undefined) {
    try { evidence = JSON.parse(row.evidence_json); } catch { throw new Error('operation_verification_corrupt_evidence'); }
  }
  return {
    id: row.operation_id,
    operationId: row.operation_id,
    actor: row.owner_id,
    ownerId: row.owner_id,
    verdict: row.verdict,
    entityId: row.entity_id ?? null,
    resultingVersion: row.resulting_version ?? null,
    currentState: row.current_state ?? null,
    currentVersion: row.current_version ?? null,
    verifiedAt: row.verified_at,
    evidence,
  };
}

function isBusyError(error) {
  if (!error) return false;
  const code = Number(error.errcode ?? error.errno ?? NaN);
  if (code === 5 || code === 6) return true; // SQLITE_BUSY / SQLITE_LOCKED
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(String(error.message || error));
}

function isUniqueViolation(error) {
  if (!error) return false;
  const code = Number(error.errcode ?? error.errno ?? NaN);
  if (code === 2067 || code === 1555) return true; // SQLITE_CONSTRAINT_UNIQUE / SQLITE_CONSTRAINT_PRIMARYKEY
  return /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(String(error.message || ''));
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

function storageFailure(error) {
  if (isBusyError(error)) return { ok: false, code: 'storage_busy', message: 'operation ledger is busy; retry later' };
  return { ok: false, code: 'storage_error', message: String((error && error.message) || error || 'storage_error').slice(0, 300) };
}

// 写事务：BEGIN IMMEDIATE 先拿写锁（读-判-写在同一临界区，避免并发同 key 双开/终态竞争）；
// 异常回滚；BUSY 有界重试整个事务。work 内只做 DB 读写与纯计算，不产生外部副作用，重试安全。
function withWriteTx(db, work) {
  for (let attempt = 1; ; attempt += 1) {
    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
      const value = work();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      if (began) { try { db.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ } }
      if (!isBusyError(error) || attempt >= BUSY_MAX_ATTEMPTS) throw error;
      sleepSync(BUSY_RETRY_DELAY_MS * attempt);
    }
  }
}

function selectByOperation(db, actor, operationId) {
  return db.prepare(`SELECT ${COLUMNS} FROM ${TABLE} WHERE owner_id = ? AND id = ?`).get(actor, operationId);
}

function selectByIdempotency(db, actor, idempotencyKey) {
  return db.prepare(`SELECT ${COLUMNS} FROM ${TABLE} WHERE owner_id = ? AND idempotency_key = ?`).get(actor, idempotencyKey);
}

function selectVerification(db, actor, operationId) {
  return db.prepare(`SELECT ${VERIFICATION_COLUMNS} FROM ${VERIFICATION_TABLE} WHERE owner_id = ? AND operation_id = ?`).get(actor, operationId);
}

/**
 * 开始（或重放）一次操作。
 * 新请求：写入 pending 行（attempts=1，createdAt=updatedAt=now），返回 {ok:true, status:'started', record}。
 * 重放：同 owner + key + requestHash + operationId + kind → 返回现有记录（不写库、不重置状态、不改时间）。
 * 冲突：见文件头；返回 {ok:false, code}，不产生任何写入。
 */
export function beginOperation(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'invalid_input' };
  const actor = nonEmptyString(input.actor);
  if (!actor) return { ok: false, code: 'invalid_actor' };
  const operationId = nonEmptyString(input.operationId);
  if (!operationId) return { ok: false, code: 'invalid_operation_id' };
  const idempotencyKey = nonEmptyString(input.idempotencyKey);
  if (!idempotencyKey) return { ok: false, code: 'invalid_idempotency_key' };
  const kind = nonEmptyString(input.kind);
  if (!kind) return { ok: false, code: 'invalid_kind' };
  const requestHash = nonEmptyString(input.requestHash);
  if (!requestHash) return { ok: false, code: 'invalid_request_hash' };
  const now = normalizeNow(input.now);
  if (!now) return { ok: false, code: 'invalid_now' };

  let db;
  try { db = ensureSqlite(); } catch (error) { return storageFailure(error); }
  try {
    return withWriteTx(db, () => {
      // 1) 幂等键优先：同 key 必须指向同一请求（同 operationId / 同 hash）；否则 idempotency_conflict。
      const byKey = selectByIdempotency(db, actor, idempotencyKey);
      if (byKey) {
        if (byKey.id !== operationId) return { ok: false, code: 'idempotency_conflict' };
        if (byKey.request_hash !== requestHash) return { ok: false, code: 'idempotency_conflict' };
        if (byKey.kind !== kind) return { ok: false, code: 'operation_conflict' };
        return { ok: true, status: 'replay', record: mapRow(byKey) };
      }
      // 2) 同 operationId 已存在但 key 不同：同一次操作换了身份 → operation_conflict。
      const byId = selectByOperation(db, actor, operationId);
      if (byId) return { ok: false, code: 'operation_conflict' };
      // 3) 新建；若 id 被其他 owner 占用（全局主键）→ 同样 operation_conflict，且不回传对方记录（不泄漏）。
      try {
        db.prepare(`INSERT INTO ${TABLE}
          (id, owner_id, idempotency_key, kind, request_hash, status, result_json, error_code, error_message, attempts, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, 1, ?, ?)`)
          .run(operationId, actor, idempotencyKey, kind, requestHash, now, now);
      } catch (error) {
        if (isUniqueViolation(error)) return { ok: false, code: 'operation_conflict' };
        throw error;
      }
      return { ok: true, status: 'started', record: mapRow(selectByOperation(db, actor, operationId)) };
    });
  } catch (error) {
    return storageFailure(error);
  }
}

/**
 * 结束一次操作：只允许 pending → succeeded | failed | unknown | cancelled。
 * - 成功：写入 status/result/error/updatedAt（createdAt、attempts 不变），返回 {ok:true, record}。
 * - 已是终态：同终态 → {ok:true, record: 原记录}（完全幂等，不采纳本次 result/error/now）；
 *             异终态 → {ok:false, code:'terminal_conflict', currentStatus, record}，DB 不改。
 * - 不存在 / 非本 owner → {ok:false, code:'not_found'}。
 * - 目标状态非法 → invalid_status；result 不可 JSON 序列化 → invalid_result；error 形状非法 → invalid_error。
 */
export function completeOperation(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'invalid_input' };
  const actor = nonEmptyString(input.actor);
  if (!actor) return { ok: false, code: 'invalid_actor' };
  const operationId = nonEmptyString(input.operationId);
  if (!operationId) return { ok: false, code: 'invalid_operation_id' };
  const status = input.status;
  if (typeof status !== 'string' || !TERMINAL_STATUSES.has(status)) return { ok: false, code: 'invalid_status' };
  const now = normalizeNow(input.now);
  if (!now) return { ok: false, code: 'invalid_now' };
  const serialized = serializeOperationResult(input.result);
  if (!serialized.ok) return { ok: false, code: 'invalid_result' };
  const error = normalizeError(input.error);
  if (!error.ok) return { ok: false, code: 'invalid_error' };

  let db;
  try { db = ensureSqlite(); } catch (e) { return storageFailure(e); }
  try {
    return withWriteTx(db, () => {
      const existing = selectByOperation(db, actor, operationId);
      if (!existing) return { ok: false, code: 'not_found' };
      if (existing.status !== 'pending') {
        const current = mapRow(existing);
        if (existing.status === status) return { ok: true, record: current };
        return { ok: false, code: 'terminal_conflict', currentStatus: existing.status, record: current };
      }
      const updated = db.prepare(`UPDATE ${TABLE}
        SET status = ?, result_json = ?, error_code = ?, error_message = ?, updated_at = ?
        WHERE owner_id = ? AND id = ? AND status = 'pending'`)
        .run(status, serialized.json, error.code, error.message, now, actor, operationId);
      if (Number(updated.changes) !== 1) {
        // 理论不可达（BEGIN IMMEDIATE 内）；防御性重读，保持同样语义。
        const latest = selectByOperation(db, actor, operationId);
        if (!latest) return { ok: false, code: 'not_found' };
        if (latest.status === status) return { ok: true, record: mapRow(latest) };
        return { ok: false, code: 'terminal_conflict', currentStatus: latest.status, record: mapRow(latest) };
      }
      return { ok: true, record: mapRow(selectByOperation(db, actor, operationId)) };
    });
  } catch (e) {
    return storageFailure(e);
  }
}

/**
 * 按 operationId 读本 owner 的账本记录（解析 result；附 status）。无记录 / 非本 owner / 入参非法 → null。
 * 存储故障（连接不可用、行 result_json 损坏）向上抛出（fail-closed）。
 */
export function getOperation(actor, operationId) {
  const owner = nonEmptyString(actor);
  const id = nonEmptyString(operationId);
  if (!owner || !id) return null;
  const row = selectByOperation(ensureSqlite(), owner, id);
  return row ? mapRow(row) : null;
}

/**
 * 按 (owner, idempotencyKey) 读账本记录。无记录 / 非本 owner / 入参非法 → null；存储故障抛出（fail-closed）。
 */
export function findOperationByIdempotency(actor, idempotencyKey) {
  const owner = nonEmptyString(actor);
  const key = nonEmptyString(idempotencyKey);
  if (!owner || !key) return null;
  const row = selectByIdempotency(ensureSqlite(), owner, key);
  return row ? mapRow(row) : null;
}

/**
 * 按 operationId 读本 owner 的独立核实记录（解析 evidence）。无记录 / 非本 owner / 入参非法 → null。
 * 存储故障（连接不可用、evidence_json 损坏）向上抛出（fail-closed，不把“读不到”伪装成“未核实”）。
 */
export function getOperationVerification(actor, operationId) {
  const owner = nonEmptyString(actor);
  const id = nonEmptyString(operationId);
  if (!owner || !id) return null;
  const row = selectVerification(ensureSqlite(), owner, id);
  return row ? mapVerificationRow(row) : null;
}

/**
 * 保存/更新一次独立核实记录（同一 operation 重复保存覆盖为最新核实；verify 记录与 ledger 分离，不改 ledger）。
 * 入参：{actor, operationId, verdict, entityId?, resultingVersion?, currentState?, currentVersion?, verifiedAt, evidence?}
 * 返回：{ok:true, record} | {ok:false, code}（invalid_* / not_found / storage_busy / storage_error）。
 * 必须先在本 owner 的账本（tomorrow_operation_ledger）中存在该 operation，否则 not_found（不泄漏其他 owner）。
 */
export function saveOperationVerification(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'invalid_input' };
  const actor = nonEmptyString(input.actor);
  if (!actor) return { ok: false, code: 'invalid_actor' };
  const operationId = nonEmptyString(input.operationId);
  if (!operationId) return { ok: false, code: 'invalid_operation_id' };
  if (typeof input.verdict !== 'string' || !VERIFICATION_VERDICTS.has(input.verdict)) return { ok: false, code: 'invalid_verdict' };
  const verifiedAt = normalizeInstant(input.verifiedAt);
  if (!verifiedAt) return { ok: false, code: 'invalid_verified_at' };
  const entity = normalizeOptionalText(input.entityId);
  if (!entity.ok) return { ok: false, code: 'invalid_entity_id' };
  const resultingVersion = normalizeOptionalVersion(input.resultingVersion);
  if (!resultingVersion.ok) return { ok: false, code: 'invalid_resulting_version' };
  const currentState = normalizeOptionalText(input.currentState);
  if (!currentState.ok) return { ok: false, code: 'invalid_current_state' };
  const currentVersion = normalizeOptionalVersion(input.currentVersion);
  if (!currentVersion.ok) return { ok: false, code: 'invalid_current_version' };
  const evidence = serializeOperationResult(input.evidence);
  if (!evidence.ok) return { ok: false, code: 'invalid_evidence' };
  const evidenceJson = evidence.json === null ? 'null' : evidence.json;

  let db;
  try { db = ensureSqlite(); } catch (error) { return storageFailure(error); }
  try {
    return withWriteTx(db, () => {
      // 先确认 operation 属于本 owner 的账本；不存在/跨 owner 统一 not_found，不读写/泄漏他人核实。
      const owned = db.prepare(`SELECT id FROM ${TABLE} WHERE owner_id = ? AND id = ?`).get(actor, operationId);
      if (!owned) return { ok: false, code: 'not_found' };
      db.prepare(`INSERT INTO ${VERIFICATION_TABLE}
        (operation_id, owner_id, verdict, entity_id, resulting_version, current_state, current_version, verified_at, evidence_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(operation_id) DO UPDATE SET
          owner_id = excluded.owner_id,
          verdict = excluded.verdict,
          entity_id = excluded.entity_id,
          resulting_version = excluded.resulting_version,
          current_state = excluded.current_state,
          current_version = excluded.current_version,
          verified_at = excluded.verified_at,
          evidence_json = excluded.evidence_json`)
        .run(operationId, actor, input.verdict, entity.value, resultingVersion.value, currentState.value, currentVersion.value, verifiedAt, evidenceJson);
      return { ok: true, record: mapVerificationRow(selectVerification(db, actor, operationId)) };
    });
  } catch (error) {
    return storageFailure(error);
  }
}
