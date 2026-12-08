#!/usr/bin/env node
// sqlite-checkpoint.mjs -- ops-only SQLite WAL checkpoint + consistent snapshot.
//
// Why: the product opens app.sqlite with `PRAGMA journal_mode = WAL` and never
// checkpoints on its own (server/store/sqlite.js). The daily backup copied the
// main DB but skipped only names ending in ".wal" -- the real files are
// "app.sqlite-wal"/"app.sqlite-shm" (suffix "-wal"), so backups shipped a DB and
// a WAL copied at different moments. This script gives ops a safe way to:
//   checkpoint  -> flush/truncate the WAL (restart-time or scheduled)
//   snapshot    -> VACUUM INTO a consistent DB copy for backups (works while the
//                  service is running; source DB is read, not written)
//
// Usage (Windows, from the repo or the deployed C:\todaycap copy):
//   node scripts/ops/sqlite-checkpoint.mjs checkpoint --mode truncate
//   node scripts/ops/sqlite-checkpoint.mjs checkpoint --mode passive --json
//   node scripts/ops/sqlite-checkpoint.mjs snapshot --db C:\todaycap\view-data\app.sqlite --out C:\temp\app.sqlite
//
// Exit codes: 0 = ok, 3 = finished but at least one DB was busy (non-fatal),
//             2 = fatal error (missing node:sqlite, unreadable DB, ...).
// This script only touches *.sqlite / *-wal / *-shm files of the paths given;
// it never writes product data rows except SQLite's own checkpoint bookkeeping.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const VALID_MODES = new Set(['passive', 'full', 'restart', 'truncate']);
const DEFAULTS = {
  dataDir: 'C:\\todaycap\\view-data',
  authnDir: 'C:\\todaycap\\view-authn',
};

function fileSize(file) {
  try { return fs.statSync(file).size; } catch { return null; }
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function quoteSqlString(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function parseArgs(argv) {
  const out = { command: '', mode: 'truncate', json: false, dataDir: DEFAULTS.dataDir, authnDir: DEFAULTS.authnDir, db: [], out: '', quiet: false };
  const args = argv.slice(2);
  out.command = (args[0] || '').toLowerCase();
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') { out.json = true; continue; }
    if (a === '--quiet') { out.quiet = true; continue; }
    if (a === '--mode') { out.mode = String(args[++i] || '').toLowerCase(); continue; }
    if (a === '--data-dir') { out.dataDir = String(args[++i] || ''); continue; }
    if (a === '--authn-dir') { out.authnDir = String(args[++i] || ''); continue; }
    if (a === '--db') { out.db.push(String(args[++i] || '')); continue; }
    if (a === '--out') { out.out = String(args[++i] || ''); continue; }
    throw new Error('unknown argument: ' + a);
  }
  return out;
}

async function loadSqlite() {
  try {
    if (typeof process.getBuiltinModule === 'function') {
      const mod = process.getBuiltinModule('node:sqlite');
      if (mod && mod.DatabaseSync) return mod;
    }
  } catch { /* fall through */ }
  try {
    const mod = await import('node:sqlite');
    if (mod && mod.DatabaseSync) return mod;
  } catch { /* fall through */ }
  return null;
}

function defaultDatabases(opts) {
  const list = [];
  for (const p of opts.db) if (p) list.push(path.resolve(p));
  if (list.length === 0) {
    list.push(path.join(opts.dataDir, 'app.sqlite'));
    list.push(path.join(opts.authnDir, 'authn.sqlite'));
  }
  return list;
}

function checkpointOne(DatabaseSync, dbPath, mode) {
  const result = { db: dbPath, exists: fs.existsSync(dbPath), mode };
  if (!result.exists) { result.skipped = 'missing'; return result; }
  const walPath = dbPath + '-wal';
  result.walBytesBefore = fileSize(walPath) ?? 0;
  let db = null;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 5000');
    try {
      const jm = db.prepare('PRAGMA journal_mode').get();
      result.journalMode = jm && (jm.journal_mode ?? jm.journalMode ?? Object.values(jm)[0]);
    } catch { /* non fatal */ }
    const row = db.prepare('PRAGMA wal_checkpoint(' + mode.toUpperCase() + ')').get() || {};
    result.busy = Number(row.busy ?? 0);
    result.walFrames = Number(row.log ?? -1);
    result.checkpointedFrames = Number(row.checkpointed ?? -1);
    result.ok = result.busy === 0;
  } catch (error) {
    result.ok = false;
    result.error = String((error && error.message) || error);
  } finally {
    try { if (db) db.close(); } catch { /* ignore */ }
  }
  result.walBytesAfter = fileSize(walPath) ?? 0;
  result.walTruncated = result.walBytesAfter < result.walBytesBefore;
  return result;
}

function snapshotOne(DatabaseSync, srcPath, outPath) {
  const result = { source: srcPath, out: outPath, exists: fs.existsSync(srcPath), ok: false };
  if (!result.exists) { result.error = 'source missing'; return result; }
  const tmpOut = outPath + '.tmp-' + process.pid + '-' + Date.now();
  try { fs.rmSync(tmpOut, { force: true }); } catch { /* ignore */ }
  try { fs.mkdirSync(path.dirname(outPath), { recursive: true }); } catch { /* ignore */ }
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let db = null;
    try {
      db = new DatabaseSync(srcPath);
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec('VACUUM INTO ' + quoteSqlString(tmpOut));
      db.close();
      db = null;
      if (!fs.existsSync(tmpOut)) throw new Error('VACUUM INTO produced no file');
      fs.rmSync(outPath, { force: true });
      fs.renameSync(tmpOut, outPath);
      result.bytes = fileSize(outPath);
      try {
        const verify = new DatabaseSync(outPath, { readOnly: true });
        const integrity = verify.prepare('PRAGMA integrity_check').get() || {};
        result.integrity = integrity.integrity_check ?? Object.values(integrity)[0] ?? null;
        verify.close();
        result.ok = result.integrity === 'ok';
        if (!result.ok) result.error = 'integrity_check != ok';
      } catch (error) {
        result.error = 'verify failed: ' + String((error && error.message) || error);
        result.ok = false;
      }
      return result;
    } catch (error) {
      lastError = error;
      try { if (db) db.close(); } catch { /* ignore */ }
      try { fs.rmSync(tmpOut, { force: true }); } catch { /* ignore */ }
      if (attempt < 3) sleepSync(500 * attempt);
    }
  }
  result.error = String((lastError && lastError.message) || lastError);
  result.attempts = 3;
  return result;
}

function emit(opts, payload, humanLines) {
  if (opts.json) {
    process.stdout.write(JSON.stringify(payload) + '\n');
    return;
  }
  for (const line of humanLines) process.stdout.write(line + '\n');
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv); } catch (error) {
    process.stderr.write('[sqlite-checkpoint] ' + String(error.message) + '\n');
    return 2;
  }
  if (!opts.command || (opts.command !== 'checkpoint' && opts.command !== 'snapshot')) {
    process.stderr.write('[sqlite-checkpoint] usage: checkpoint|snapshot [--mode truncate] [--data-dir D] [--authn-dir D] [--db F] [--out F] [--json]\n');
    return 2;
  }
  if (opts.command === 'checkpoint' && !VALID_MODES.has(opts.mode)) {
    process.stderr.write('[sqlite-checkpoint] invalid --mode: ' + opts.mode + '\n');
    return 2;
  }
  const sqlite = await loadSqlite();
  if (!sqlite || !sqlite.DatabaseSync) {
    process.stderr.write('[sqlite-checkpoint] node:sqlite unavailable (need Node >= 22.5)\n');
    return 2;
  }
  const { DatabaseSync } = sqlite;
  if (opts.command === 'snapshot') {
    if (opts.db.length !== 1 || !opts.out) {
      process.stderr.write('[sqlite-checkpoint] snapshot requires --db <src> and --out <dst>\n');
      return 2;
    }
    const result = snapshotOne(DatabaseSync, path.resolve(opts.db[0]), path.resolve(opts.out));
    const payload = { ok: result.ok, command: 'snapshot', generatedAt: new Date().toISOString(), result };
    emit(opts, payload, [
      '[sqlite-checkpoint] snapshot ' + (result.ok ? 'OK' : 'FAILED') + ' ' + result.source + ' -> ' + result.out +
        (result.bytes != null ? ' (' + result.bytes + ' bytes, integrity=' + result.integrity + ')' : '') +
        (result.error ? ' error=' + result.error : ''),
    ]);
    return result.ok ? 0 : 2;
  }
  const dbs = defaultDatabases(opts);
  const results = dbs.map((dbPath) => checkpointOne(DatabaseSync, dbPath, opts.mode));
  const fatal = results.some((r) => r.exists && r.error);
  const busy = results.some((r) => r.exists && r.ok === false && !r.error);
  const walBefore = results.reduce((sum, r) => sum + (r.walBytesBefore || 0), 0);
  const walAfter = results.reduce((sum, r) => sum + (r.walBytesAfter || 0), 0);
  const payload = {
    ok: !fatal && !busy,
    command: 'checkpoint',
    mode: opts.mode,
    generatedAt: new Date().toISOString(),
    walBytesBefore: walBefore,
    walBytesAfter: walAfter,
    busy,
    databases: results,
  };
  const human = results.map((r) => {
    if (r.skipped) return '[sqlite-checkpoint] skip ' + r.db + ' (' + r.skipped + ')';
    if (r.error) return '[sqlite-checkpoint] FAIL ' + r.db + ': ' + r.error;
    return '[sqlite-checkpoint] ' + r.db + ' mode=' + r.mode + ' journal=' + r.journalMode +
      ' busy=' + r.busy + ' wal=' + (r.walBytesBefore ?? '?') + 'B->' + (r.walBytesAfter ?? '?') + 'B' +
      ' frames=' + r.walFrames + '/' + r.checkpointedFrames;
  });
  emit(opts, payload, human);
  if (fatal) return 2;
  if (busy) return 3;
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  process.stderr.write('[sqlite-checkpoint] fatal: ' + String((error && error.message) || error) + '\n');
  process.exitCode = 2;
});
