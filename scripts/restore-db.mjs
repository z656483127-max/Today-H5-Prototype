// 用法: node scripts/restore-db.mjs <备份主库文件>。恢复期间暂停写入该实例的应用。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { backupsDir, configuredStores, dataDir, dbPath, inScope, listComponents, within, withBackupDirectoryLock } from './backup-scope.mjs';
import { checkPlainPath, fileDigest, matchesSnapshot, readRestoreManifest, verifyRestoredScope } from '../server/tomorrow/restoreVerify.js';
import { withFileLock } from '../server/tomorrow/fileLock.js';

const sidecars = ['-wal', '-shm', '-journal'];
const journal = path.join(dataDir, '.restore-in-progress');
const same = (a, b) => path.relative(a, b) === '';
const key = file => process.platform === 'win32' ? file.toLowerCase() : file;

function checkDestination(file, kind) {
  if (!path.isAbsolute(file) || !inScope(file, kind) || within(backupsDir, file)) throw new Error('恢复路径超出当前实例: ' + file);
  checkPlainPath(file);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('恢复目标不是普通文件: ' + file);
}

function validateSnapshot(source, assetsDir) {
  const scope = readRestoreManifest(assetsDir, source);
  if (!same(scope.dataDir, dataDir) || !same(scope.entries[0].file, dbPath)) throw new Error('快照与当前业务目录不符');
  if (scope.configuredStores) {
    const configured = configuredStores();
    if (scope.configuredStores.length !== configured.length
      || !configured.every((s, i) => same(s.file, scope.configuredStores[i].file))) throw new Error('快照与当前账号库或记忆库配置不一致');
  }
  const covered = new Set(scope.entries.map(entry => key(entry.file)));
  const current = listComponents();
  for (const component of [...current.sqlite, ...current.json]) {
    if (!covered.has(key(component))) throw new Error('当前业务组件未被快照覆盖: ' + component);
  }
  for (const entry of scope.entries) {
    checkDestination(entry.file, entry.kind);
    if (same(source, entry.file) || within(assetsDir, entry.file)) throw new Error('快照与目标重叠: ' + entry.file);
    if (!matchesSnapshot(entry.asset, entry)) throw new Error('缺少快照文件或校验不符: ' + entry.asset);
  }
  return scope.entries;
}

const temporary = (file, id) => file + '.restore-' + id + '.tmp';
const beforeDirectory = id => path.join(backupsDir, 'pre-restore-' + id);
function remember(directory, files, target, kind, suffix) {
  const file = target + suffix;
  checkPlainPath(file);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  let sha256 = null;
  if (stat) {
    if (!stat.isFile()) throw new Error('恢复目标不是普通文件: ' + file);
    const copy = path.join(directory, String(files.length));
    fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
    sha256 = fileDigest(copy);
  }
  files.push({ target, kind, suffix, sha256 });
}

// Before images include WAL and rollback journals. Keep them until the entire
// scope verifies. A process that dies during installation leaves the marker;
// the next restore under the same lock rolls back before starting again.
function rollback() {
  checkPlainPath(journal);
  const { id, directory } = JSON.parse(fs.readFileSync(journal, 'utf8'));
  if (!/^[a-f\d-]{36}$/i.test(id) || !same(directory, beforeDirectory(id))) throw new Error('恢复事务目录不符');
  const index = path.join(directory, 'files.json');
  checkPlainPath(index);
  const files = JSON.parse(fs.readFileSync(index, 'utf8'));
  for (const [i, entry] of files.entries()) {
    checkDestination(entry.target, entry.kind);
    if (entry.suffix !== '' && (entry.kind !== 'sqlite' || !sidecars.includes(entry.suffix))) throw new Error('恢复日志条目不合法');
    checkPlainPath(entry.target + entry.suffix);
    if (entry.sha256 !== null) {
      const backup = path.join(directory, String(i));
      checkPlainPath(backup);
      if (fileDigest(backup) !== entry.sha256) throw new Error('恢复前副本校验不符: ' + backup);
    }
  }
  for (const [i, entry] of files.entries()) {
    const file = entry.target + entry.suffix;
    const stage = temporary(file, id);
    fs.rmSync(stage, { force: true });
    if (entry.sha256 === null) fs.rmSync(file, { force: true });
    else {
      fs.copyFileSync(path.join(directory, String(i)), stage, fs.constants.COPYFILE_EXCL);
      fs.renameSync(stage, file);
    }
  }
  fs.unlinkSync(journal);
}

function restore(source) {
  if (!/\.sqlite$/i.test(source)) throw new Error('请选择带清单的备份主库文件');
  const assetsDir = source.replace(/\.sqlite$/i, '.assets');
  if (fs.existsSync(journal)) rollback();
  const entries = validateSnapshot(source, assetsDir);
  const id = randomUUID();
  const before = beforeDirectory(id);
  checkPlainPath(before);
  fs.mkdirSync(before, { recursive: true });
  const files = [];
  const staged = [];
  try {
    for (const entry of entries) {
      fs.mkdirSync(path.dirname(entry.file), { recursive: true });
      const stage = temporary(entry.file, id);
      fs.copyFileSync(entry.asset, stage, fs.constants.COPYFILE_EXCL);
      staged.push(stage);
      if (!matchesSnapshot(stage, entry)) throw new Error('暂存校验失败: ' + entry.file);
      remember(before, files, entry.file, entry.kind, '');
      if (entry.kind === 'sqlite') {
        for (const suffix of sidecars) remember(before, files, entry.file, entry.kind, suffix);
      }
    }
    fs.writeFileSync(path.join(before, 'files.json'), JSON.stringify(files), { flag: 'wx' });
    const marker = temporary(journal, id);
    fs.writeFileSync(marker, JSON.stringify({ id, directory: before }), { flag: 'wx' });
    staged.push(marker);
    fs.renameSync(marker, journal);
    try {
      for (const entry of entries) {
        if (entry.kind === 'sqlite') for (const suffix of sidecars) fs.rmSync(entry.file + suffix, { force: true });
        fs.renameSync(temporary(entry.file, id), entry.file);
      }
      const result = verifyRestoredScope({ assetsDir, mainDbPath: dbPath, components: entries.slice(1).map(e => e.file) });
      if (!result.ok) throw new Error('恢复后校验失败: ' + JSON.stringify(result));
      fs.unlinkSync(journal);
    } catch (failure) {
      try { rollback(); } catch (recovery) {
        throw new Error(failure.message + '；回滚未完成，下次恢复将重试。' + recovery.message);
      }
      throw failure;
    }
    console.log('已恢复并逐文件校验 ' + entries.length + ' 个文件；恢复前副本 ' + before);
  } finally {
    for (const file of staged) fs.rmSync(file, { force: true });
  }
}

try {
  if (!process.argv[2]) throw new Error('用法: node scripts/restore-db.mjs <备份文件>');
  const source = path.resolve(process.argv[2]);
  checkPlainPath(source);
  checkPlainPath(journal);
  withBackupDirectoryLock(path.dirname(source), () => withFileLock(journal, () => restore(source)));
} catch (error) {
  console.error('恢复失败: ' + error.message);
  process.exitCode = 1;
}
