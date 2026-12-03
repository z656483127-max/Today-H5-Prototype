import fs from 'node:fs';
import path from 'node:path';

export const BILLING_DIMENSIONS = Object.freeze(['chat_runs', 'deepseek_search_requests', 'tavily_credits']);
export const LOCK_REASONS = Object.freeze([
  'payment_locked', 'trial_expired_locked', 'abuse_locked', 'admin_locked',
  'usage_locked', 'version_blocked', 'account_paused', 'authorized_trial_usage_locked',
]);
export function isLockReason(value) {
  return LOCK_REASONS.includes(value);
}

const BILLING_VERSION = 1;
const DAY_MS = 86_400_000;
const DISPATCH_TIMEOUT_MS = 10 * 60_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const BILLING_STATES = new Set(['confirmed', 'not_sent', 'unknown']);

const SCHEMA = `
  CREATE TABLE billing_periods (
    actor TEXT NOT NULL,
    dimension TEXT NOT NULL CHECK (dimension IN ('chat_runs', 'deepseek_search_requests', 'tavily_credits')),
    period_start INTEGER NOT NULL,
    period_end INTEGER NOT NULL CHECK (period_end > period_start),
    unit_limit INTEGER NOT NULL CHECK (unit_limit >= 0),
    used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
    reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
    CHECK (used <= unit_limit - reserved),
    PRIMARY KEY (actor, dimension, period_start)
  ) STRICT;
  CREATE TABLE billing_dispatches (
    actor TEXT NOT NULL,
    request_id TEXT NOT NULL,
    dimension TEXT NOT NULL,
    period_start INTEGER NOT NULL,
    units INTEGER NOT NULL CHECK (units > 0),
    state TEXT NOT NULL CHECK (state IN ('dispatching', 'confirmed', 'not_sent', 'unknown')),
    actual_units INTEGER CHECK (actual_units BETWEEN 0 AND units),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK ((state = 'confirmed') = (actual_units IS NOT NULL)),
    PRIMARY KEY (actor, request_id),
    FOREIGN KEY (actor, dimension, period_start) REFERENCES billing_periods (actor, dimension, period_start)
  ) STRICT;
`;

export function billingEnabled(env = process.env) {
  return env.TOMORROW_BILLING_ENABLED === '1';
}

function billingPath(env) {
  return env.TOMORROW_BILLING_DB || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'billing.sqlite');
}

function validIdentity(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
    && value.trim() === value && !/[\u0000-\u001F\u007F]/u.test(value);
}

function validUnits(value, minimum) {
  return Number.isSafeInteger(value) && value >= minimum;
}

function dayAt(now) {
  // The xagent non-points quotas use a Shanghai calendar day. Current China
  // Standard Time is UTC+08:00 regardless of the server's local time zone.
  const start = Math.floor((now + SHANGHAI_OFFSET_MS) / DAY_MS) * DAY_MS - SHANGHAI_OFFSET_MS;
  return { start, end: start + DAY_MS };
}

function validTime(now) {
  return Number.isSafeInteger(now) && now >= 0 && now < 8_640_000_000_000_000 - DAY_MS;
}

function limitFor(env, dimension) {
  const raw = env['TOMORROW_BILLING_' + dimension.toUpperCase() + '_LIMIT'];
  if (raw === undefined) return 0;
  return typeof raw === 'string' && /^\d+$/u.test(raw) && validUnits(Number(raw), 0) ? Number(raw) : null;
}

const fail = (status, code, error, details) => ({ ok: false, status, code: 'billing.' + code, error, ...details });
const invalidInput = () => fail(400, 'invalid_input', '用量请求或结算参数无效');
const invalidConfig = () => fail(503, 'invalid_config', '账本限额配置无效');
const notFound = () => fail(404, 'not_found', '用量请求不存在');
const unavailable = () => fail(503, 'storage_error', '用量账本暂时不可用');
const drift = () => fail(503, 'storage_error', '用量预占与额度账本不一致');
const conflict = () => fail(409, 'conflict', '用量请求与原记录不一致');

function exists(filePath) {
  try {
    if (!fs.statSync(filePath).isFile()) throw new Error('Billing path is not a file');
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function useDatabase(filePath, { write, create }, operate) {
  if (create) fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(filePath, { readOnly: !write });
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version === 0 && create) db.exec(SCHEMA + ' PRAGMA user_version = 1;');
      else if (version !== BILLING_VERSION) throw new Error('Unsupported billing schema');
      const result = operate(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

function dispatchOf(db, actor, requestId) {
  return db.prepare(`
    SELECT d.*, p.period_end FROM billing_dispatches d
    JOIN billing_periods p USING (actor, dimension, period_start)
    WHERE d.actor = ? AND d.request_id = ?
  `).get(actor, requestId);
}

function mapDispatch(row) {
  return {
    requestId: row.request_id,
    dimension: row.dimension,
    state: row.state,
    units: row.units,
    actualUnits: row.actual_units ?? null,
    periodStart: new Date(row.period_start).toISOString(),
    periodEnd: new Date(row.period_end).toISOString(),
  };
}

function periodOf(db, { actor, dimension, start }) {
  return db.prepare(`
    SELECT unit_limit, used, reserved, period_start, period_end
    FROM billing_periods WHERE actor = ? AND dimension = ? AND period_start = ?
  `).get(actor, dimension, start);
}

// Preserve quota until a provider receipt proves what actually happened.
function markStaleDispatches(db, actor, now, timeoutMs) {
  db.exec(`CREATE INDEX IF NOT EXISTS billing_inflight_by_actor_time
    ON billing_dispatches(actor, updated_at) WHERE state = 'dispatching'`);
  return db.prepare(`
    UPDATE billing_dispatches SET state = 'unknown', updated_at = ?
    WHERE actor = ? AND state = 'dispatching' AND updated_at <= ?
  `).run(now, actor, now - timeoutMs).changes;
}

export function sweepStaleUsageDispatches({ actor, env = process.env, now = Date.now(), timeoutMs = DISPATCH_TIMEOUT_MS } = {}) {
  if (!billingEnabled(env)) return { ok: true, enabled: false, changed: 0 };
  if (!validIdentity(actor) || !validTime(now) || !validUnits(timeoutMs, 1)) return invalidInput();
  try {
    const filePath = billingPath(env);
    if (!exists(filePath)) return { ok: true, enabled: true, changed: 0 };
    return useDatabase(filePath, { write: true }, (db) => ({
      ok: true, enabled: true, changed: markStaleDispatches(db, actor, now, timeoutMs),
    }));
  } catch {
    return unavailable();
  }
}

function reserve(db, { actor, requestId, dimension, units, now, limit }) {
  markStaleDispatches(db, actor, now, DISPATCH_TIMEOUT_MS);
  const existing = dispatchOf(db, actor, requestId);
  if (existing) {
    if (existing.dimension !== dimension || existing.units !== units) return conflict();
    return { ok: true, enabled: true, shouldDispatch: false, created: false, duplicate: true, usage: mapDispatch(existing) };
  }

  const { start, end } = dayAt(now);
  const period = periodOf(db, { actor, dimension, start });
  const remaining = period ? period.unit_limit - period.used - period.reserved : limit;
  if (remaining < units) return fail(429, 'quota_exceeded', '用量额度不足', { dimension, remaining });

  if (!period) {
    db.prepare(`
      INSERT INTO billing_periods (actor, dimension, period_start, period_end, unit_limit)
      VALUES (?, ?, ?, ?, ?)
    `).run(actor, dimension, start, end, limit);
  }
  const held = db.prepare(`
    UPDATE billing_periods SET reserved = reserved + ?
    WHERE actor = ? AND dimension = ? AND period_start = ? AND unit_limit - used - reserved >= ?
  `).run(units, actor, dimension, start, units);
  if (!held.changes) throw new Error('Unable to reserve available quota');
  db.prepare(`
    INSERT INTO billing_dispatches (actor, request_id, dimension, period_start, units, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'dispatching', ?, ?)
  `).run(actor, requestId, dimension, start, units, now, now);

  const usage = mapDispatch({ request_id: requestId, dimension, state: 'dispatching', units, period_start: start, period_end: end });
  return { ok: true, enabled: true, shouldDispatch: true, created: true, duplicate: false, usage };
}

export function beginUsageDispatch({ actor, requestId, dimension, units, env = process.env, now = Date.now() } = {}) {
  if (!billingEnabled(env)) {
    return { ok: true, enabled: false, shouldDispatch: true, created: false, duplicate: false, usage: null };
  }
  if (!validIdentity(actor) || !validIdentity(requestId) || !BILLING_DIMENSIONS.includes(dimension)
      || !validUnits(units, 1) || !validTime(now)) return invalidInput();
  const limit = limitFor(env, dimension);
  if (limit === null) return invalidConfig();
  try {
    return useDatabase(billingPath(env), { write: true, create: true },
      (db) => reserve(db, { actor, requestId, dimension, units, now, limit }));
  } catch {
    return unavailable();
  }
}

function saveDispatchState(db, row, state, actualUnits, now) {
  db.prepare(`
    UPDATE billing_dispatches SET state = ?, actual_units = ?, updated_at = ?
    WHERE actor = ? AND request_id = ?
  `).run(state, actualUnits, now, row.actor, row.request_id);
  return mapDispatch({ ...row, state, actual_units: actualUnits });
}

function settle(db, { actor, requestId, state, actualUnits, now }) {
  const row = dispatchOf(db, actor, requestId);
  if (!row) return notFound();
  if (row.state === state && row.actual_units === actualUnits) {
    return { ok: true, enabled: true, duplicate: true, usage: mapDispatch(row) };
  }
  if (row.state === 'confirmed' || row.state === 'not_sent') return conflict();

  if (actualUnits !== null && actualUnits > row.units) {
    const usage = row.state === 'unknown' ? mapDispatch(row) : saveDispatchState(db, row, 'unknown', null, now);
    return fail(409, 'usage_exceeds_reservation', '确认用量超过预占，已保留预占待核对', { usage });
  }

  if (state !== 'unknown') {
    const applied = db.prepare(`
      UPDATE billing_periods SET reserved = reserved - ?, used = used + ?
      WHERE actor = ? AND dimension = ? AND period_start = ? AND reserved >= ?
    `).run(row.units, actualUnits ?? 0, actor, row.dimension, row.period_start, row.units);
    if (!applied.changes) return drift();
  }
  const usage = saveDispatchState(db, row, state, actualUnits, now);
  return { ok: true, enabled: true, duplicate: false, usage };
}

export function settleUsageDispatch({ actor, requestId, state, actualUnits, env = process.env, now = Date.now() } = {}) {
  if (!billingEnabled(env)) return { ok: true, enabled: false, duplicate: false, usage: null };
  if (!validIdentity(actor) || !validIdentity(requestId) || !BILLING_STATES.has(state) || !validTime(now)
      || (state === 'confirmed' ? !validUnits(actualUnits, 0) : actualUnits != null)) return invalidInput();
  try {
    const filePath = billingPath(env);
    if (!exists(filePath)) return notFound();
    return useDatabase(filePath, { write: true },
      (db) => settle(db, { actor, requestId, state, actualUnits: actualUnits ?? null, now }));
  } catch {
    return unavailable();
  }
}


const RECONCILIATION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS billing_reconciliations (
    actor TEXT NOT NULL,
    request_id TEXT NOT NULL,
    operator TEXT NOT NULL,
    reason TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('settle', 'release')),
    decided_at INTEGER NOT NULL,
    PRIMARY KEY (actor, request_id),
    FOREIGN KEY (actor, request_id) REFERENCES billing_dispatches (actor, request_id)
  ) STRICT;
`;

const recordIdFor = (actor, requestId) => Buffer.from(JSON.stringify([actor, requestId])).toString('base64url');

function recordKey(recordId) {
  if (typeof recordId !== 'string' || recordId.length > 4096 || !/^[A-Za-z0-9_-]+$/u.test(recordId)) return null;
  try {
    const fields = JSON.parse(Buffer.from(recordId, 'base64url').toString('utf8'));
    if (!Array.isArray(fields) || fields.length !== 2 || !fields.every(validIdentity)) return null;
    return recordIdFor(...fields) === recordId ? fields : null;
  } catch {
    return null;
  }
}

export function listBillingRecords({ owner, requestId, state = 'pending' } = {}, { env = process.env } = {}) {
  if ((owner !== undefined && !validIdentity(owner)) || (requestId !== undefined && !validIdentity(requestId))
    || (state !== 'pending' && state !== 'dispatching' && !BILLING_STATES.has(state))) return invalidInput();
  try {
    const filePath = billingPath(env);
    if (!exists(filePath)) return { ok: true, records: [], truncated: false };
    const records = useDatabase(filePath, { write: false }, (db) => db.prepare(`
      SELECT d.*, p.period_end FROM billing_dispatches d
      JOIN billing_periods p USING (actor, dimension, period_start)
      WHERE d.state = ? AND (? IS NULL OR d.actor = ?) AND (? IS NULL OR d.request_id = ?)
      ORDER BY d.updated_at DESC, d.actor, d.request_id LIMIT 101
    `).all(state === 'pending' ? 'unknown' : state, owner ?? null, owner ?? null, requestId ?? null, requestId ?? null));
    return { ok: true, truncated: records.length > 100, records: records.slice(0, 100).map(row => ({
      recordId: recordIdFor(row.actor, row.request_id),
      owner: row.actor,
      ...mapDispatch(row),
    })) };
  } catch {
    return unavailable();
  }
}

export function reconcileBillingRecord({ recordId, owner, decision, reason, operator } = {},
  { env = process.env, now = Date.now() } = {}) {
  const key = recordKey(recordId);
  if (!key || !validIdentity(operator) || !validTime(now) || !['settle', 'release'].includes(decision)
    || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) return invalidInput();
  const [actor, requestId] = key;
  if (owner !== undefined && owner !== actor) return fail(403, 'owner_mismatch', '记录与指定账号不一致');
  try {
    const filePath = billingPath(env);
    if (!exists(filePath)) return notFound();
    return useDatabase(filePath, { write: true }, (db) => {
      const row = dispatchOf(db, actor, requestId);
      if (!row) return notFound();
      if (row.state === 'dispatching') return fail(409, 'in_progress', '生成中，不能核对');
      db.exec(RECONCILIATION_SCHEMA);
      const prior = db.prepare(`
        SELECT operator, reason, decision, decided_at AS decidedAt
        FROM billing_reconciliations WHERE actor = ? AND request_id = ?
      `).get(actor, requestId);
      if (prior) {
        if (prior.decision !== decision) return conflict();
        return { ok: true, duplicate: true, message: '已处理', usage: mapDispatch(row), audit: prior };
      }
      if (row.state !== 'unknown') return conflict();
      const state = decision === 'settle' ? 'confirmed' : 'not_sent';
      const result = settle(db, { actor, requestId, state, actualUnits: state === 'confirmed' ? row.units : null, now });
      if (!result.ok) return result;
      const audit = { operator, reason: reason.trim(), decision, decidedAt: now };
      db.prepare(`
        INSERT INTO billing_reconciliations (actor, request_id, operator, reason, decision, decided_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(actor, requestId, audit.operator, audit.reason, audit.decision, audit.decidedAt);
      return { ...result, audit };
    });
  } catch {
    return unavailable();
  }
}

function remainingFor(db, actor, env, { start, end }) {
  const dimensions = {};
  for (const dimension of BILLING_DIMENSIONS) {
    const persisted = db ? periodOf(db, { actor, dimension, start }) : null;
    const limit = persisted?.unit_limit ?? limitFor(env, dimension);
    if (limit === null) return invalidConfig();
    const used = persisted?.used ?? 0;
    const reserved = persisted?.reserved ?? 0;
    dimensions[dimension] = {
      limit, used, reserved, remaining: limit - used - reserved,
      periodStart: new Date(persisted?.period_start ?? start).toISOString(),
      periodEnd: new Date(persisted?.period_end ?? end).toISOString(),
    };
  }
  return { ok: true, enabled: true, dimensions };
}

export function billingRemaining({ actor, env = process.env, now = Date.now() } = {}) {
  if (!billingEnabled(env)) return { ok: true, enabled: false, dimensions: {} };
  if (!validIdentity(actor) || !validTime(now)) return invalidInput();
  try {
    const filePath = billingPath(env);
    const period = dayAt(now);
    return exists(filePath)
      ? useDatabase(filePath, { write: false }, (db) => remainingFor(db, actor, env, period))
      : remainingFor(null, actor, env, period);
  } catch {
    return unavailable();
  }
}
