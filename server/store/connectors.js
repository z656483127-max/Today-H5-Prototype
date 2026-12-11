// 连接器存储（G2 · 能力层 · 2026-12-11）【L3 存储】
//
// 存储契约（任务卡「接口约定」）：新持久化一律走 server/store + server/data/migrations/（本文件配 048_connectors.sql），
// 不新建 JSON 文件。三张表：
//   connector_accounts —— 谁连了哪个连接器、状态、作用域、有效期（状态机落点）
//   connector_tokens   —— 授权凭证的 **密文信封**（AES-256-GCM，绝不落明文；撤销/过期即删除）
//   connector_audit    —— 授权变更留痕（connect / revoke / expire）
//
// 密钥：CONNECTOR_TOKEN_SECRET（secret，不进仓库）。开关打开但未配置密钥 → 显式 token_key_missing，
// 不降级成明文、不静默成功。AAD 绑定 owner+connector：信封被挪到别的账号/连接器上解不开。
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { ensureSqlite } from './sqlite.js';

export const CONNECTOR_TTL_MS = 30 * 86400e3;
const KEY_MIN_CHARS = 32;
const DB_ERROR = 'connector.storage_error';

function nowIso(now) {
  const n = typeof now === 'function' ? now() : now;
  return new Date(Number.isFinite(n) ? n : Date.now()).toISOString();
}

function tokenKey(env = process.env) {
  const secret = String((env && env.CONNECTOR_TOKEN_SECRET) || '');
  if (secret.length < KEY_MIN_CHARS) return null;
  return createHash('sha256').update(secret).digest();
}

function aadOf(actor, connectorId) {
  return Buffer.from(String(actor) + '\u0000' + String(connectorId), 'utf8');
}

/** 把凭证密封成可落库的信封（JSON 字符串）。返回 {ok, envelope} | {ok:false, code, message}。 */
export function sealConnectorToken({ actor, connectorId, token, env = process.env } = {}) {
  const key = tokenKey(env);
  if (!key) return { ok: false, code: 'connector.token_key_missing', message: '连接器凭证密钥未配置（CONNECTOR_TOKEN_SECRET 至少 32 字符），不落明文' };
  if (typeof token !== 'string' || !token) return { ok: false, code: 'connector.token_missing', message: '连接器授权凭证为空' };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aadOf(actor, connectorId));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return {
    ok: true,
    envelope: JSON.stringify({
      v: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      data: data.toString('base64url'),
    }),
  };
}

/** 解开信封。返回 {ok:true, token} | {ok:false, code, message}。 */
export function openConnectorToken({ actor, connectorId, envelope, env = process.env } = {}) {
  const key = tokenKey(env);
  if (!key) return { ok: false, code: 'connector.token_key_missing', message: '连接器凭证密钥未配置（CONNECTOR_TOKEN_SECRET 至少 32 字符）' };
  let parsed;
  try { parsed = JSON.parse(String(envelope || '')); } catch { parsed = null; }
  if (!parsed || parsed.v !== 1 || parsed.alg !== 'aes-256-gcm' || typeof parsed.iv !== 'string' || typeof parsed.tag !== 'string' || typeof parsed.data !== 'string') {
    return { ok: false, code: 'connector.token_corrupt', message: '连接器凭证信封损坏，需要重新连接' };
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'base64url'));
    decipher.setAAD(aadOf(actor, connectorId));
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(parsed.data, 'base64url')), decipher.final()]);
    return { ok: true, token: plain.toString('utf8') };
  } catch {
    return { ok: false, code: 'connector.token_corrupt', message: '连接器凭证解不开（密钥变更或信封被改动），需要重新连接' };
  }
}

function db() {
  return ensureSqlite();
}

function mapAccount(row) {
  if (!row) return null;
  let scopes = [];
  try { scopes = JSON.parse(row.scopes_json || '[]'); } catch { scopes = []; }
  return {
    actor: row.owner_id,
    connectorId: row.connector_id,
    state: row.state,
    authType: row.auth_type,
    scopes: Array.isArray(scopes) ? scopes : [],
    connectedAt: row.connected_at || null,
    expiresAt: row.expires_at || null,
    revokedAt: row.revoked_at || null,
    updatedAt: row.updated_at,
    version: Number(row.version) || 1,
  };
}

function appendAudit(handle, { actor, connectorId, event, detail = null, at }) {
  handle.prepare('INSERT INTO connector_audit(audit_id, owner_id, connector_id, event, detail_json, at) VALUES (?,?,?,?,?,?)')
    .run(randomUUID(), actor, connectorId, event, detail ? JSON.stringify(detail) : null, at);
}

export function readConnectorAccount({ actor, connectorId } = {}) {
  try {
    const row = db().prepare('SELECT * FROM connector_accounts WHERE owner_id=? AND connector_id=?').get(actor, connectorId);
    return { ok: true, account: mapAccount(row) };
  } catch (e) {
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
}

export function listConnectorAccounts({ actor } = {}) {
  try {
    const rows = db().prepare('SELECT * FROM connector_accounts WHERE owner_id=? ORDER BY connector_id').all(actor);
    return { ok: true, accounts: rows.map(mapAccount) };
  } catch (e) {
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
}

/**
 * 连接（或重连）：写账号行 + 密文令牌 + 留痕，一个事务。
 * 返回 {ok:true, account} | {ok:false, code, message}。密钥缺失时先失败，库不写。
 */
export function connectConnector({ actor, connectorId, authType, scopes, token, ttlMs = CONNECTOR_TTL_MS, env = process.env, now = Date.now() } = {}) {
  const sealed = sealConnectorToken({ actor, connectorId, token, env });
  if (!sealed.ok) return sealed;
  const at = nowIso(now);
  const expiresAt = new Date((typeof now === 'function' ? now() : now) + ttlMs).toISOString();
  let handle;
  try {
    handle = db();
    handle.exec('BEGIN');
    handle.prepare(`
      INSERT INTO connector_accounts(owner_id, connector_id, state, auth_type, scopes_json, connected_at, expires_at, revoked_at, updated_at, version)
      VALUES (?,?,?,?,?,?,?,NULL,?,1)
      ON CONFLICT(owner_id, connector_id) DO UPDATE SET
        state='connected', auth_type=excluded.auth_type, scopes_json=excluded.scopes_json,
        connected_at=excluded.connected_at, expires_at=excluded.expires_at, revoked_at=NULL,
        updated_at=excluded.updated_at, version=connector_accounts.version+1
    `).run(actor, connectorId, 'connected', authType, JSON.stringify(scopes || []), at, expiresAt, at);
    handle.prepare(`
      INSERT INTO connector_tokens(owner_id, connector_id, envelope, created_at, expires_at)
      VALUES (?,?,?,?,?)
      ON CONFLICT(owner_id, connector_id) DO UPDATE SET
        envelope=excluded.envelope, created_at=excluded.created_at, expires_at=excluded.expires_at
    `).run(actor, connectorId, sealed.envelope, at, expiresAt);
    appendAudit(handle, { actor, connectorId, event: 'connect', at, detail: { scopes: scopes || [], authType } });
    handle.exec('COMMIT');
    const row = handle.prepare('SELECT * FROM connector_accounts WHERE owner_id=? AND connector_id=?').get(actor, connectorId);
    return { ok: true, account: mapAccount(row) };
  } catch (e) {
    try { handle && handle.exec('ROLLBACK'); } catch { /* 事务已结束 */ }
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
}

/**
 * 撤销：状态转 revoked + 删令牌（撤销后清理）+ 留痕。幂等：已撤销返回 changed:false。
 * 未连接过 → 不建行，返回 changed:false（state=unconnected）。
 */
export function revokeConnector({ actor, connectorId, now = Date.now() } = {}) {
  const at = nowIso(now);
  let handle;
  try {
    handle = db();
    handle.exec('BEGIN');
    const row = handle.prepare('SELECT * FROM connector_accounts WHERE owner_id=? AND connector_id=?').get(actor, connectorId);
    if (!row) {
      handle.exec('COMMIT');
      return { ok: true, changed: false, account: null };
    }
    if (row.state === 'revoked') {
      handle.prepare('DELETE FROM connector_tokens WHERE owner_id=? AND connector_id=?').run(actor, connectorId);
      handle.exec('COMMIT');
      return { ok: true, changed: false, account: mapAccount(row) };
    }
    handle.prepare('UPDATE connector_accounts SET state=?, revoked_at=?, updated_at=?, version=version+1 WHERE owner_id=? AND connector_id=?')
      .run('revoked', at, at, actor, connectorId);
    handle.prepare('DELETE FROM connector_tokens WHERE owner_id=? AND connector_id=?').run(actor, connectorId);
    appendAudit(handle, { actor, connectorId, event: 'revoke', at, detail: { previous: row.state } });
    handle.exec('COMMIT');
    const updated = handle.prepare('SELECT * FROM connector_accounts WHERE owner_id=? AND connector_id=?').get(actor, connectorId);
    return { ok: true, changed: true, account: mapAccount(updated) };
  } catch (e) {
    try { handle && handle.exec('ROLLBACK'); } catch { /* 事务已结束 */ }
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
}

/** 过期迁移：connected → expired + 删令牌（过期也不留凭证）+ 留痕。幂等。 */
export function expireConnector({ actor, connectorId, now = Date.now() } = {}) {
  const at = nowIso(now);
  let handle;
  try {
    handle = db();
    handle.exec('BEGIN');
    const row = handle.prepare('SELECT * FROM connector_accounts WHERE owner_id=? AND connector_id=?').get(actor, connectorId);
    if (!row || row.state !== 'connected') {
      handle.exec('COMMIT');
      return { ok: true, changed: false, account: mapAccount(row) };
    }
    handle.prepare('UPDATE connector_accounts SET state=?, updated_at=?, version=version+1 WHERE owner_id=? AND connector_id=?')
      .run('expired', at, actor, connectorId);
    handle.prepare('DELETE FROM connector_tokens WHERE owner_id=? AND connector_id=?').run(actor, connectorId);
    appendAudit(handle, { actor, connectorId, event: 'expire', at, detail: { expiresAt: row.expires_at } });
    handle.exec('COMMIT');
    const updated = handle.prepare('SELECT * FROM connector_accounts WHERE owner_id=? AND connector_id=?').get(actor, connectorId);
    return { ok: true, changed: true, account: mapAccount(updated) };
  } catch (e) {
    try { handle && handle.exec('ROLLBACK'); } catch { /* 事务已结束 */ }
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
}

/** 取明文凭证只在本进程内用（调用连接器动作前校验授权）。库里只有密文。 */
export function readConnectorToken({ actor, connectorId, env = process.env } = {}) {
  let row;
  try {
    row = db().prepare('SELECT envelope FROM connector_tokens WHERE owner_id=? AND connector_id=?').get(actor, connectorId);
  } catch (e) {
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
  if (!row) return { ok: false, code: 'connector.token_missing', message: '连接器已无授权凭证（未连接、已过期或已撤销）' };
  return openConnectorToken({ actor, connectorId, envelope: row.envelope, env });
}

export function listConnectorAudit({ actor, connectorId, limit = 20 } = {}) {
  try {
    const size = Math.max(1, Math.min(200, Number(limit) || 20));
    const rows = connectorId
      ? db().prepare('SELECT * FROM connector_audit WHERE owner_id=? AND connector_id=? ORDER BY at DESC LIMIT ?').all(actor, connectorId, size)
      : db().prepare('SELECT * FROM connector_audit WHERE owner_id=? ORDER BY at DESC LIMIT ?').all(actor, size);
    return {
      ok: true,
      events: rows.map((r) => ({ id: r.audit_id, connectorId: r.connector_id, event: r.event, at: r.at, detail: r.detail_json ? JSON.parse(r.detail_json) : null })),
    };
  } catch (e) {
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
}

/** 账号注销清除（与 ownerPurge 同口径）：账号行、令牌、留痕一起删。 */
export function purgeConnectorOwner({ actor } = {}) {
  let handle;
  try {
    handle = db();
    handle.exec('BEGIN');
    handle.prepare('DELETE FROM connector_tokens WHERE owner_id=?').run(actor);
    handle.prepare('DELETE FROM connector_accounts WHERE owner_id=?').run(actor);
    handle.prepare('DELETE FROM connector_audit WHERE owner_id=?').run(actor);
    handle.exec('COMMIT');
    return { ok: true };
  } catch (e) {
    try { handle && handle.exec('ROLLBACK'); } catch { /* 事务已结束 */ }
    return { ok: false, code: DB_ERROR, message: String((e && e.message) || e) };
  }
}
