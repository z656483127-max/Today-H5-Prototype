import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function fileDigest(file) {
  const hash = createHash('sha256');
  const block = Buffer.allocUnsafe(128 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let size;
    while ((size = fs.readSync(fd, block)) > 0) hash.update(block.subarray(0, size));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

// A path may not exist yet (a restore into an empty instance), but an existing
// ancestor must not redirect file operations to another directory.
export function checkPlainPath(file) {
  let current = path.resolve(file);
  for (;;) {
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('文件路径含链接: ' + current);
    const parent = path.dirname(current);
    if (current === parent) return;
    current = parent;
  }
}

const pathKey = file => process.platform === 'win32' ? file.toLowerCase() : file;
function safeRelative(file) {
  return typeof file === 'string' && !file.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || part.includes(':'));
}

export function readRestoreManifest(assetsDir, mainAsset) {
  const directory = path.resolve(assetsDir);
  const manifestPath = path.join(directory, 'manifest.json');
  checkPlainPath(manifestPath);
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (m.version !== 1 || !path.isAbsolute(m.source.dataDir) || !path.isAbsolute(m.source.mainDatabase)
    || !Array.isArray(m.companions.sqlite) || !Array.isArray(m.companions.json)) throw new Error('恢复清单结构不合法');
  const seen = new Set(), assets = new Set();
  function row(entry, target, kind, asset) {
    if (!safeRelative(entry.file) || !path.isAbsolute(target) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0
      || !/^[0-9a-f]{64}$/i.test(entry.sha256)) throw new Error('恢复清单文件条目不合法');
    const file = path.resolve(target);
    if (seen.has(pathKey(file)) || assets.has(pathKey(asset))) throw new Error('恢复清单文件重复: ' + file);
    seen.add(pathKey(file));
    assets.add(pathKey(asset));
    checkPlainPath(asset);
    return { file, kind, asset, bytes: entry.bytes, sha256: entry.sha256.toLowerCase() };
  }
  if (!safeRelative(m.main.file) || /[\\/]/.test(m.main.file)) throw new Error('主快照文件名不合法');
  const sibling = path.resolve(directory, '..', m.main.file);
  // v1 backup CLI places the main database next to .assets. A self-contained
  // manifest may instead keep it in the assets directory.
  const useSibling = path.basename(directory) === m.main.file.replace(/\.sqlite$/i, '.assets');
  const primary = useSibling ? sibling : path.join(directory, m.main.file);
  if (mainAsset && path.relative(primary, path.resolve(mainAsset)) !== '') throw new Error('主快照与清单不一致');
  const entries = [row(m.main, m.source.mainDatabase, 'sqlite', primary)];
  for (const kind of ['sqlite', 'json']) {
    for (const entry of m.companions[kind]) entries.push(row(entry, entry.source, kind, path.resolve(directory, entry.file)));
  }
  const configuredStores = m.source.configuredStores;
  if (configuredStores !== undefined) {
    if (!Array.isArray(configuredStores) || configuredStores.some(s =>
      !path.isAbsolute(s.file) || typeof s.present !== 'boolean'
      || seen.has(pathKey(path.resolve(s.file))) !== s.present)) throw new Error('恢复清单的组件与快照范围不符');
  }
  return { dataDir: path.resolve(m.source.dataDir), configuredStores, entries };
}

export function matchesSnapshot(file, entry) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size === entry.bytes && fileDigest(file) === entry.sha256;
}

export function verifyRestoredScope({ assetsDir, mainDbPath, components } = {}) {
  const missing = [], mismatched = [], uncovered = [];
  try {
    const { entries } = readRestoreManifest(assetsDir);
    entries[0].file = path.resolve(mainDbPath);
    const covered = new Set(entries.slice(1).map(entry => pathKey(entry.file)));
    for (const component of components) {
      const file = path.resolve(component);
      if (!covered.has(pathKey(file))) uncovered.push(file);
    }
    for (const entry of entries) {
      checkPlainPath(entry.file);
      if (!fs.existsSync(entry.file)) missing.push(entry.file);
      else if (!matchesSnapshot(entry.asset, entry) || !matchesSnapshot(entry.file, entry)) mismatched.push(entry.file);
    }
    return { ok: !missing.length && !mismatched.length && !uncovered.length, missing, mismatched, uncovered };
  } catch {
    return { ok: false, reason: 'invalid_manifest', missing: [], mismatched: [], uncovered: [] };
  }
}
