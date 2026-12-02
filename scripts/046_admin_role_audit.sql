-- Canonical migration for spec section 3.6: verbatim copy of the prep pack,
-- plus one P0 extension line (created_at, review M-3): spec section 3.6
-- itself defines no created_at, so the user-list "created" column had no
-- source. This file is therefore no longer a verbatim section 3.6 copy;
-- the extension line is marked below. See the delivery report for the
-- remaining gap (per-user data counts are still undefined by the spec).
-- First-run-only for the five ADD COLUMN lines: a re-run errors on those
-- lines (duplicate column name), so run them once and skip them afterwards.
-- The CREATE TABLE / CREATE INDEX lines are safe to re-run.
-- Migration 046: admin role + account status + audit log + invite codes
-- Source: Zhao's pasted spec (2026-12-02), section 3.6, transcribed verbatim,
-- plus the created_at extension line.
-- Applies to the main repo's sqlite accounts store. Run once.
-- The CREATE TABLE statements are safe to re-run (IF NOT EXISTS), but
-- the ADD COLUMN lines are NOT: SQLite has no ADD COLUMN IF NOT EXISTS,
-- so a re-run errors with "duplicate column name" on those five lines
-- only — skip them, do not edit anything else. Does NOT touch frozen
-- counterexamples, business APIs, owner isolation, or store.json.

ALTER TABLE accounts ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE accounts ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE accounts ADD COLUMN display_name TEXT;
ALTER TABLE accounts ADD COLUMN last_login_at INTEGER;
-- P0 extension (review M-3, not in spec section 3.6): account creation time,
-- set at insert for accounts created after this migration; older accounts stay NULL.
ALTER TABLE accounts ADD COLUMN created_at INTEGER;

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor_owner_id TEXT,
  action TEXT NOT NULL,
  target_owner_id TEXT,
  detail TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(at);

CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'user',
  max_uses INTEGER NOT NULL DEFAULT 1,
  used INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
