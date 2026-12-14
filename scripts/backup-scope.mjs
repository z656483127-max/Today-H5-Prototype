import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../server/tomorrow/fileLock.js';

export const dataDir = path.resolve(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'));
export const dbPath = path.join(dataDir, 'app.sqlite');
export const backupsDir = path.join(process.cwd(), 'backups');
// Retention and restoration share the same catalog of named snapshots.
export function withBackupDirectoryLock(directory, work) {
  return withFileLock(path.join(directory, '.backup-directory'), work);
}
const oldData = path.join(process.cwd(), '.data');
const sqliteOverrides = [process.env.TOMORROW_AUTHN_DB, process.env.TOMORROW_BILLING_DB, process.env.TOMORROW_SQLITE_PATH /* E0 迁移热数据库 */].filter(Boolean).map(p => path.resolve(p));
const jsonOverrides = [process.env.TOMORROW_MEMORY_PATH, process.env.LEGACY_STORE_DIR && path.join(process.env.LEGACY_STORE_DIR, 'store.json')]
  .filter(Boolean).map(p => path.resolve(p));

export function within(root, file) {
  const rel = path.relative(root, file);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

const same = (a, b) => path.relative(a, b) === '';

// Preserve the distinction between a not-yet-created component and an asset
// removed from an otherwise valid manifest, including configured overrides.
export function configuredStores() {
  const account = path.resolve(process.env.TOMORROW_AUTHN_DB || path.join(dataDir, 'authn.sqlite'));
  const memory = path.resolve(process.env.TOMORROW_MEMORY_PATH || path.join(dataDir, 'memory.json'));
  return [account, memory].map(file => ({
    file, present: fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true,
  }));
}

export function inScope(file, kind) {
  if (within(backupsDir, file)) return false;
  if (kind === 'sqlite') {
    return sqliteOverrides.some(p => same(p, file)) || (within(dataDir, file) && /\.sqlite$/i.test(file));
  }
  return jsonOverrides.some(p => same(p, file)) || ((within(dataDir, file) || within(oldData, file))
    && /\.(?:json|jsonl|ndjson)$/i.test(file) && !/[.](lock|tmp)([.-].*)?$/i.test(path.basename(file)));
}

export function listComponents() {
  const files = new Set();
  function scan(directory) {
    if (within(backupsDir, directory) || !fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      // 任何名为 backups 的子目录都不进组件清单：老备份/其它实例的备份不能又被当成当前业务组件快照一遍。
      if (entry.isDirectory()) { if (entry.name === 'backups') continue; scan(file); }
      else if (entry.isFile()) files.add(file);
    }
  }
  scan(dataDir);
  if (!within(dataDir, oldData)) scan(oldData);
  for (const file of [...sqliteOverrides, ...jsonOverrides]) {
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) files.add(file);
  }
  const sqlite = [], json = [];
  for (const file of files) {
    if (same(file, dbPath)) continue;
    if (inScope(file, 'sqlite')) sqlite.push(file);
    else if (inScope(file, 'json')) json.push(file);
  }
  return { sqlite: sqlite.sort(), json: json.sort() };
}
