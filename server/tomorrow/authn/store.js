import fs from 'node:fs';
import path from 'node:path';
import { authnDbPath } from './config.js';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS accounts (',
  'owner_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL',
  ') STRICT;',
  'CREATE TABLE IF NOT EXISTS sessions (',
  'owner_id TEXT PRIMARY KEY REFERENCES accounts(owner_id),',
  'token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL',
  ') STRICT;',
].join(' ');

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

export function accountFor(db, username) {
  return db.prepare('SELECT owner_id, username, password_hash FROM accounts WHERE username = ?').get(username);
}

export function sessionFor(db, tokenHash, now) {
  return db.prepare(
    'SELECT a.owner_id, a.username, a.password_hash FROM sessions AS s JOIN accounts AS a USING (owner_id) '
    + 'WHERE s.token_hash = ? AND s.expires_at > ?'
  ).get(tokenHash, now);
}

export function replaceSession(db, ownerId, tokenHash, expiresAt) {
  db.prepare(
    'INSERT INTO sessions (owner_id, token_hash, expires_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(owner_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at'
  ).run(ownerId, tokenHash, expiresAt);
}
