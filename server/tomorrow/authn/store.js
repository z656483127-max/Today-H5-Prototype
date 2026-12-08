import fs from 'node:fs';
import path from 'node:path';
import { authnDbPath } from './config.js';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS accounts (',
  'owner_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,',
  "role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active',",
  'display_name TEXT, last_login_at INTEGER, created_at INTEGER',
  ') STRICT;',
  'CREATE TABLE IF NOT EXISTS sessions (',
  'owner_id TEXT NOT NULL REFERENCES accounts(owner_id),',
  'token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL',
  ') STRICT;',
  'CREATE TABLE IF NOT EXISTS audit_logs (',
  'id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor_owner_id TEXT,',
  'action TEXT NOT NULL, target_owner_id TEXT, detail TEXT, ip TEXT',
  ');',
  'CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(at);',
  'CREATE TABLE IF NOT EXISTS invite_codes (',
  "code TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user',",
  'max_uses INTEGER NOT NULL DEFAULT 1, used INTEGER NOT NULL DEFAULT 0,',
  'expires_at INTEGER, created_by TEXT, created_at INTEGER NOT NULL',
  ');',
].join(' ');

// Columns added to accounts by migration 046. Applied one by one only when
// missing, so running this twice (or on a fresh database) is a no-op.
const ADMIN_ACCOUNT_COLUMNS = [
  ['role', "TEXT NOT NULL DEFAULT 'user'"],
  ['status', "TEXT NOT NULL DEFAULT 'active'"],
  ['display_name', 'TEXT'],
  ['last_login_at', 'INTEGER'],
  // P0 extension (review M-3): account creation time, not in spec section 3.6.
  ['created_at', 'INTEGER'],
];

const AUDIT_AND_INVITE_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS audit_logs (',
  'id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor_owner_id TEXT,',
  'action TEXT NOT NULL, target_owner_id TEXT, detail TEXT, ip TEXT',
  ');',
  'CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(at);',
  'CREATE TABLE IF NOT EXISTS invite_codes (',
  "code TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user',",
  'max_uses INTEGER NOT NULL DEFAULT 1, used INTEGER NOT NULL DEFAULT 0,',
  'expires_at INTEGER, created_by TEXT, created_at INTEGER NOT NULL',
  ');',
].join(' ');

// Bring an existing database up to the admin schema. Idempotent: returns the
// list of account columns added by this call (empty on a second run).
export function ensureAdminSchema(db) {
  const existing = new Set(
    db.prepare('PRAGMA table_info(accounts)').all().map((row) => row.name),
  );
  const added = [];
  for (const [name, definition] of ADMIN_ACCOUNT_COLUMNS) {
    if (existing.has(name)) continue;
    db.exec('ALTER TABLE accounts ADD COLUMN ' + name + ' ' + definition);
    added.push(name);
  }
  db.exec(AUDIT_AND_INVITE_SCHEMA);
  return added;
}

export function withAuthDatabase(env, work, { create = false, readOnly = false } = {}) {
  const filePath = authnDbPath(env);
  if (create) fs.mkdirSync(path.dirname(filePath), { recursive: true });
  else if (!fs.statSync(filePath).isFile()) throw new Error('authn database unavailable');

  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(filePath, { readOnly });
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500;');
    if (create) db.exec(SCHEMA);
    return work(db);
  } finally {
    db.close();
  }
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const ACCOUNT_COLUMNS = 'owner_id, username, password_hash, role, status, display_name, last_login_at, created_at';

export function accountFor(db, username) {
  return db.prepare('SELECT ' + ACCOUNT_COLUMNS + ' FROM accounts WHERE username = ?').get(username);
}

export function accountByOwnerId(db, ownerId) {
  return db.prepare('SELECT ' + ACCOUNT_COLUMNS + ' FROM accounts WHERE owner_id = ?').get(ownerId);
}

export function sessionFor(db, tokenHash, now) {
  return db.prepare(
    'SELECT a.owner_id, a.username, a.password_hash FROM sessions AS s JOIN accounts AS a USING (owner_id) '
    + 'WHERE s.token_hash = ? AND s.expires_at > ? AND a.status = \'active\'',
  ).get(tokenHash, now);
}

export function addSession(db, ownerId, tokenHash, expiresAt, now) {
  // The caller holds a write transaction. Existing cookies survive the schema upgrade.
  if (db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'owner_id' && column.pk)) {
    db.exec(`
      CREATE TABLE sessions_multi (
        owner_id TEXT NOT NULL REFERENCES accounts(owner_id),
        token_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      ) STRICT;
      INSERT INTO sessions_multi (owner_id, token_hash, expires_at)
        SELECT owner_id, token_hash, expires_at FROM sessions;
      DROP TABLE sessions;
      ALTER TABLE sessions_multi RENAME TO sessions;
    `);
  }
  db.exec('CREATE INDEX IF NOT EXISTS sessions_by_owner ON sessions(owner_id, expires_at)');
  db.prepare('DELETE FROM sessions WHERE owner_id = ? AND expires_at <= ?').run(ownerId, now);
  db.prepare('INSERT INTO sessions (owner_id, token_hash, expires_at) VALUES (?, ?, ?)').run(ownerId, tokenHash, expiresAt);
}

export function revokeSessions(db, ownerId) {
  return db.prepare('DELETE FROM sessions WHERE owner_id = ?').run(ownerId);
}

export function listAccounts(db, { search = '', limit = 50, offset = 0 } = {}) {
  const pattern = search
    ? '%' + String(search).replace(/[%_\\]/g, (char) => '\\' + char) + '%'
    : null;
  const searchClause = pattern ? " AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')" : '';
  // 已删除账号（status='deleted'）不进入管理列表
  const clause = "WHERE status != 'deleted'" + searchClause;
  const args = pattern ? [pattern, pattern] : [];
  const rows = db.prepare(
    'SELECT ' + ACCOUNT_COLUMNS + ' FROM accounts ' + clause + ' ORDER BY username ASC LIMIT ? OFFSET ?',
  ).all(...args, limit, offset);
  const total = db.prepare('SELECT COUNT(*) AS total FROM accounts ' + clause).get(...args).total;
  return { rows, total };
}

export function updateAccountRole(db, ownerId, role) {
  return db.prepare('UPDATE accounts SET role = ? WHERE owner_id = ?').run(role, ownerId);
}

export function updateAccountStatus(db, ownerId, status) {
  return db.prepare('UPDATE accounts SET status = ? WHERE owner_id = ?').run(status, ownerId);
}

export function updateAccountPassword(db, ownerId, passwordHash) {
  return db.prepare('UPDATE accounts SET password_hash = ? WHERE owner_id = ?').run(passwordHash, ownerId);
}

export function updateAccountDisplayName(db, ownerId, displayName) {
  return db.prepare('UPDATE accounts SET display_name = ? WHERE owner_id = ?').run(displayName, ownerId);
}

export function insertAuditLog(db, { at, actorOwnerId = null, action, targetOwnerId = null, detail = null, ip = null }) {
  return db.prepare(
    'INSERT INTO audit_logs (at, actor_owner_id, action, target_owner_id, detail, ip) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(at, actorOwnerId, action, targetOwnerId, detail, ip);
}

export function listAuditLogs(db, { action, actorOwnerId, limit = 50, offset = 0 } = {}) {
  const conditions = [];
  const params = [];
  if (action) {
    conditions.push('action = ?');
    params.push(action);
  }
  if (actorOwnerId) {
    conditions.push('actor_owner_id = ?');
    params.push(actorOwnerId);
  }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const rows = db.prepare(
    'SELECT id, at, actor_owner_id, action, target_owner_id, detail, ip FROM audit_logs '
    + where + ' ORDER BY at DESC, id DESC LIMIT ? OFFSET ?',
  ).all(...params, limit, offset);
  const total = db.prepare('SELECT COUNT(*) AS total FROM audit_logs ' + where).get(...params).total;
  return { rows, total };
}
