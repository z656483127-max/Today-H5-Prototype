import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';

const backup = fileURLToPath(new URL('./backup-db.mjs', import.meta.url));
const restore = fileURLToPath(new URL('./restore-db.mjs', import.meta.url));

// Loaded only in fixture CLI processes. Run a second real CLI synchronously
// at the name check or first staging copy, with no wall-clock timing race.
function installBarrier() {
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const { MODE, BACKUP, RESULT, STORE_DATA_DIR } = process.env;
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [process.env.FIXED]));
    }
  };
  let fired = false;
  function runCompetingBackup() {
    fired = true;
    const result = spawnSync(process.execPath, ['--require', __filename, BACKUP, '1'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 10000,
      env: { ...process.env, MODE: '', FIXED: MODE === 'restore' ? '2031-01-01T00:00:00Z' : process.env.FIXED },
    });
    fs.writeFileSync(RESULT, JSON.stringify({ status: result.status, stderr: result.stderr }));
    // If the second backup published, an independent committed write forces
    // the first one down its cleanup path, exposing deletion of the winner.
    if (MODE === 'backup' && result.status === 0) {
      const db = new (require('node:sqlite').DatabaseSync)(path.join(STORE_DATA_DIR, 'app.sqlite'));
      try { db.exec('INSERT INTO example VALUES (2)'); } finally { db.close(); }
    }
  }
  const exists = fs.existsSync;
  fs.existsSync = function (file) {
    const present = exists(file);
    if (!fired && MODE === 'backup' && !present && /^app-.*\.sqlite$/.test(path.basename(file))) runCompetingBackup();
    return present;
  };
  const copy = fs.copyFileSync;
  fs.copyFileSync = function (source, target, ...args) {
    if (!fired && MODE === 'restore' && String(target).endsWith('.tmp')) runCompetingBackup();
    return copy.call(fs, source, target, ...args);
  };
}

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-backup-concurrency-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const data = path.join(cwd, 'data');
  const backups = path.join(cwd, 'backups');
  fs.mkdirSync(data);
  const db = new DatabaseSync(path.join(data, 'app.sqlite'));
  try { db.exec('CREATE TABLE example (id INTEGER PRIMARY KEY); INSERT INTO example VALUES (1)'); }
  finally { db.close(); }
  const preload = path.join(cwd, 'barrier.cjs');
  const result = path.join(cwd, 'competing-backup.json');
  fs.writeFileSync(preload, '(' + installBarrier.toString() + ')();');
  const run = (script, args = [], mode = '') => spawnSync(process.execPath, ['--require', preload, script, ...args], {
    cwd, encoding: 'utf8', timeout: 20000,
    env: { SystemRoot: process.env.SystemRoot, TMP: cwd, TEMP: cwd, STORE_DATA_DIR: data, BACKUP: backup,
      RESULT: result, MODE: mode, FIXED: '2030-01-01T00:00:00Z' },
  });
  return {
    run, backups, contender: () => JSON.parse(fs.readFileSync(result, 'utf8')),
    snapshots: () => fs.readdirSync(backups).filter(file => /^app-.*\.sqlite$/.test(file)),
  };
}

function assertBlocked(result) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /EEXIST|正在使用|锁/);
}

test('same-timestamp backups cannot delete another successful snapshot during cleanup', t => {
  const f = fixture(t);
  const first = f.run(backup, [], 'backup');
  assert.equal(first.status, 0, first.stderr);
  assertBlocked(f.contender());
  assert.equal(f.snapshots().length, 1);
  const retry = f.run(backup);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(f.snapshots().length, 2);
  for (const name of f.snapshots()) {
    const restored = f.run(restore, [path.join(f.backups, name)]);
    assert.equal(restored.status, 0, restored.stderr);
  }
});

test('retention cannot prune the source while another process restores it', t => {
  const f = fixture(t);
  const first = f.run(backup);
  assert.equal(first.status, 0, first.stderr);
  const [name] = f.snapshots();
  const restoring = f.run(restore, [path.join(f.backups, name)], 'restore');
  assert.equal(restoring.status, 0, restoring.stderr);
  assertBlocked(f.contender());
  assert.deepEqual(f.snapshots(), [name]);
});
