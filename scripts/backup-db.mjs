// 用法: node scripts/backup-db.mjs [keep=7]
//
// P1-07 热备缺行修复。旧实现先 PRAGMA wal_checkpoint(TRUNCATE)（返回值被忽略），
// 再 fs.copyFileSync(data/app.sqlite)：活跃读事务下 checkpoint 必然 busy，WAL 中
// 已提交的行没有并回主库文件，复制出的是旧快照，但命令仍退出 0。
//
// 本版一致性策略：
// 1) 主库 checkpoint 只读诊断：读取 {busy, log, checkpointed}。busy!=0 或
//    checkpointed < log 时禁止走“复制主库文件”路径（原缺行根因），改由在线备份
//    取快照；需要该情形也严格非 0 退出时设置 BACKUP_FAIL_ON_BUSY_CHECKPOINT=1。
// 2) 快照统一用 SQLite 在线备份 API：VACUUM INTO 生成包含 WAL 已提交行的一致
//    事务快照（单文件、无 -wal/-shm 依赖），不再 copyFileSync 主库。
// 3) 快照后独立打开校验：快照自身 checkpoint busy!=0 或 WAL 未合并即非 0 退出；
//    integrity_check 必须为 ok，并统计各表行数；打印快照时点（UTC 与本地）。
// 4) 覆盖整机灾备范围：data/ 下其他 SQLite（账号 authn.sqlite、账本 billing.sqlite）
//    与 JSON 域（app.db.json、tomorrow-state.json、.data/store.json 等）一并快照到
//    同名 .assets/ 目录并写 manifest.json；任一项失败显式非 0 退出。
// 5) 保留最近 keep 份（默认 7）清理逻辑。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { backupsDir, configuredStores, dataDir, dbPath, listComponents, withBackupDirectoryLock } from './backup-scope.mjs';

const root = process.cwd();
const keepRaw = process.argv[2];
const keep = keepRaw === undefined || keepRaw === '' ? 7 : Number(keepRaw);
if (!Number.isInteger(keep) || keep < 1) {
  console.error('keep 必须是正整数，收到: ' + String(keepRaw));
  process.exit(2);
}

const SNAPSHOT_BUSY_TIMEOUT_MS = 3000;
const SNAPSHOT_ATTEMPTS = 3;
const BUSY_ERRCODES = new Set([5, 6]); // SQLITE_BUSY / SQLITE_LOCKED
const created = { target: null, assetsDir: null };

function isBusy(error) {
  return !!error && BUSY_ERRCODES.has(Number(error.errcode));
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function sqlString(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function safeUnlink(filePath) {
  try { fs.rmSync(filePath, { force: true }); } catch { /* 尽力清理 */ }
}

function formatLocalTime(iso) {
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
    + sign + pad(Math.floor(absolute / 60)) + ':' + pad(absolute % 60);
}

function openSqlite(filePath, { readOnly = false, busyTimeoutMs = SNAPSHOT_BUSY_TIMEOUT_MS } = {}) {
  if (typeof process.getBuiltinModule !== 'function') throw new Error('当前 Node.js 不支持 node:sqlite（需要 >=22.3）');
  const sqlite = process.getBuiltinModule('node:sqlite');
  if (!sqlite || !sqlite.DatabaseSync) throw new Error('当前 Node.js 没有 node:sqlite（需要 >=22.3）');
  const db = new sqlite.DatabaseSync(filePath, { readOnly });
  db.exec('PRAGMA busy_timeout = ' + Number(busyTimeoutMs));
  return db;
}

// 读取 PRAGMA wal_checkpoint 的 {busy, log, checkpointed}；busy!=0 表示有读者/写者
// 让 checkpoint 无法完成，此时主库文件不是完整基准。
function readCheckpointStatus(db) {
  const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  const status = {
    busy: Number(row?.busy),
    log: Number(row?.log),
    checkpointed: Number(row?.checkpointed),
  };
  if (![status.busy, status.log, status.checkpointed].every(Number.isInteger)) {
    throw new Error('checkpoint 返回值不可解析: ' + JSON.stringify(row));
  }
  return status;
}

function checkpointComplete(status) {
  if (status.busy !== 0) return false;
  if (status.log === -1 && status.checkpointed === -1) return true; // 非 WAL 库，无 WAL 依赖
  return status.log >= 0 && status.checkpointed >= status.log;
}

function auditLiveCheckpoint() {
  if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) throw new Error('缺少 ' + dbPath);
  const db = openSqlite(dbPath, { busyTimeoutMs: 0 });
  try {
    const status = readCheckpointStatus(db);
    if (!checkpointComplete(status)) {
      const message = '主库 WAL checkpoint 未完成（busy=' + status.busy + ', log=' + status.log
        + ', checkpointed=' + status.checkpointed + '）：已提交行可能仍在 WAL，禁止复制主库文件；'
        + '改用 VACUUM INTO 在线快照（包含 WAL 已提交行）。';
      if (process.env.BACKUP_FAIL_ON_BUSY_CHECKPOINT === '1') throw new Error(message);
      return status;
    }
    return status;
  } catch (error) {
    if (!isBusy(error)) throw error;
    const message = '主库 WAL checkpoint 繁忙（database is locked）：已提交行可能仍在 WAL，禁止复制主库文件；改用 VACUUM INTO 在线快照。';
    if (process.env.BACKUP_FAIL_ON_BUSY_CHECKPOINT === '1') throw new Error(message);
    return { busy: 1, log: -1, checkpointed: -1 };
  } finally {
    db.close();
  }
}

// 用 SQLite 在线备份 API 生成一致快照；VACUUM INTO 不复制主库文件，
// 读到的是包含 WAL 已提交行的事务快照，活跃读者/持续写入下仍完整。
function snapshotSqlite(sourcePath, targetPath) {
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) throw new Error('缺少 ' + sourcePath);
  safeUnlink(targetPath);
  // 只读连接做 VACUUM INTO：不取写锁、关闭时不回写/checkpoint 源库 WAL，源库 data_version 不变
  // （此前读改写连接在 close 时 checkpoint，把稳定窗口判成「数据变了」→ 活实例永远备不上）。
  const db = openSqlite(sourcePath, { readOnly: true });
  try {
    let lastError = null;
    for (let attempt = 1; attempt <= SNAPSHOT_ATTEMPTS; attempt++) {
      try {
        db.exec('VACUUM INTO ' + sqlString(targetPath));
        return;
      } catch (error) {
        lastError = error;
        safeUnlink(targetPath);
        if (!isBusy(error)) throw error;
        if (attempt < SNAPSHOT_ATTEMPTS) sleepSync(attempt * 250);
      }
    }
    throw lastError;
  } finally {
    db.close();
  }
}

// 备份后独立打开快照校验：自身 checkpoint 必须 busy=0（WAL 模式还要求已合并），
// integrity_check 必须 ok，并统计各表行数。
function verifySqliteSnapshot(filePath, label) {
  const db = openSqlite(filePath, { busyTimeoutMs: 0 });
  try {
    const journalMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? 'unknown');
    let checkpoint;
    try { checkpoint = readCheckpointStatus(db); } catch (error) {
      if (isBusy(error)) checkpoint = { busy: 1, log: -1, checkpointed: -1 };
      else throw error;
    }
    if (checkpoint.busy !== 0) {
      throw new Error(label + ' 快照 checkpoint busy=' + checkpoint.busy + '，快照不自包含');
    }
    if (journalMode === 'wal' && !(checkpoint.log >= 0 && checkpoint.checkpointed === checkpoint.log)) {
      throw new Error(label + ' 快照 WAL 未合并（log=' + checkpoint.log + ', checkpointed=' + checkpoint.checkpointed + '）');
    }
    if (journalMode !== 'wal') {
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(filePath + suffix)) throw new Error(label + ' 快照仍有 ' + suffix + ' 依赖，不是单文件快照');
      }
    }
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => String(Object.values(row)[0])).join('; ');
    if (integrity !== 'ok') throw new Error(label + ' 快照 integrity_check 失败: ' + integrity);
    const counts = {};
    let rows = 0;
    for (const entry of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
      const name = String(entry.name);
      const count = Number(db.prepare('SELECT COUNT(*) AS c FROM "' + name.replace(/"/g, '""') + '"').get().c);
      counts[name] = count;
      rows += count;
    }
    return { journalMode, integrity, tables: counts, rows, batches: counts.batches ?? null };
  } finally {
    db.close();
  }
}

// JSON 域按字节快照；非原子写入可能读到半截，重试到可解析（仍失败则显式失败）。
function copyJsonFile(sourcePath, targetPath) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const bytes = fs.readFileSync(sourcePath);
    if (/\.json$/i.test(sourcePath)) {
      try { JSON.parse(bytes.toString('utf8')); } catch (error) {
        lastError = error;
        if (attempt < 5) { sleepSync(60); continue; }
        throw new Error('JSON 无法解析（备份期间可能仍在写入）: ' + sourcePath + ' :: ' + error.message);
      }
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, bytes);
    return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  throw lastError;
}

function artifactRelativePath(filePath) {
  const absolute = path.resolve(filePath);
  const relative = path.relative(root, absolute);
  if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return relative;
  return path.join('external', path.basename(path.dirname(absolute)) + '-' + path.basename(absolute));
}

function uniqueDestination(baseDir, relativePath) {
  let relative = relativePath;
  let candidate = path.join(baseDir, relative);
  let index = 1;
  while (fs.existsSync(candidate)) {
    const extension = path.extname(relative);
    relative = relative.slice(0, relative.length - extension.length) + '-' + index + extension;
    candidate = path.join(baseDir, relative);
    index++;
  }
  return candidate;
}

function prune(keepCount) {
  const mainFiles = fs.readdirSync(backupsDir)
    .filter((name) => /^app-.*\.sqlite$/.test(name) && fs.statSync(path.join(backupsDir, name)).isFile())
    .sort();
  const extra = mainFiles.length - keepCount;
  for (let index = 0; index < extra; index++) {
    const name = mainFiles[index];
    fs.rmSync(path.join(backupsDir, name), { force: true });
    fs.rmSync(path.join(backupsDir, name.replace(/\.sqlite$/i, '.assets')), { recursive: true, force: true });
    console.log('清理旧备份 ' + name);
  }
  for (const name of fs.readdirSync(backupsDir)) {
    if (!/^app-.*\.assets$/.test(name)) continue;
    if (fs.existsSync(path.join(backupsDir, name.replace(/\.assets$/i, '.sqlite')))) continue;
    fs.rmSync(path.join(backupsDir, name), { recursive: true, force: true });
    console.log('清理无主快照目录 ' + name);
  }
}

// Each SQLite connection observes commits from other connections. If any
// domain changes during capture, discard the whole package rather than publish
// otherwise valid individual files from different instants.
// 2026-12-13（P1-4 线上备份修复）：高换手遥测 JSON（心跳/运行账/告警/预算/队列）不参与稳定性比对——
// 它们秒级~分钟级就会被后台回路原子改写，导致在线实例永远备不上。这些文件仍会进快照，由 copyJsonFile
// 的「读到可解析为止」保证单文件完整；跨文件一致性只对业务域文件（memory/messages/usage 等）保持严格。
// 稳定性检查失败时重试若干次（默认 4 次，间隔 1.5s），活实例也有窗口能备上；仍失败才显式报错。
const VOLATILE_JSON = new Set([
  'loop-heartbeats.json', 'loop-alerts.json', 'run-ledger.json', 'agent-task-budget.json',
  'dynamics-state.json', 'capability-usage.json', 'engagement-quota.json', 'proactive-queue.json',
  'proactive-shadow.json', 'usage.json', 'x9.json', 'x9feed.json', 'ask-log.json', 'asks.json',
  'judge-wake.json', 'scene-state.json', 'timing-feedback.json', 'verifier-log.json',
]);
function duringStableScope(work) {
  const files = listComponents();
  const observers = [];
  const identity = file => {
    const { dev, ino, birthtimeNs } = fs.statSync(file, { bigint: true });
    return [dev, ino, birthtimeNs];
  };
  const jsonStamp = file => {
    const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs];
  };
  const volatile = file => VOLATILE_JSON.has(path.basename(file));
  try {
    for (const file of [dbPath, ...files.sqlite]) {
      const db = openSqlite(file, { readOnly: true });
      observers.push({ file, db });
    }
    const dbStamp = ({ file, db }) => [identity(file), db.prepare('PRAGMA data_version').get().data_version];
    const attempts = Number(process.env.BACKUP_STABILITY_ATTEMPTS) || 4;
    for (let attempt = 0; ; attempt++) {
      const stableJson = files.json.filter(file => !volatile(file));
      const before = { sqlite: observers.map(dbStamp), json: stableJson.map(jsonStamp) };
      const publish = work(files);
      const stable = isDeepStrictEqual(files, listComponents())
        && isDeepStrictEqual(before.sqlite, observers.map(dbStamp))
        && isDeepStrictEqual(before.json, stableJson.map(jsonStamp));
      if (stable) {
        publish();
        return;
      }
      if (process.env.BACKUP_DEBUG === '1') {
        const nowSqlite = observers.map(dbStamp);
        const nowJson = stableJson.map(jsonStamp);
        const changedSqlite = before.sqlite.map((stamp, i) => (
          stamp[0][0] === nowSqlite[i][0][0] && stamp[0][1] === nowSqlite[i][0][1] && stamp[0][2] === nowSqlite[i][0][2] && stamp[1] === nowSqlite[i][1]
            ? null : path.basename(observers[i].file)));
        const changedJson = stableJson.filter((file, i) => {
          const a = before.json[i], b = jsonStamp(file);
          return !(a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] && a[4] === b[4]);
        }).map((file) => path.basename(file));
        console.log('[backup-debug] 不稳定来源 sqlite=' + JSON.stringify(changedSqlite) + ' json=' + JSON.stringify(changedJson));
      }
      if (created.target) {
        safeUnlink(created.target);
        fs.rmSync(created.assetsDir, { recursive: true, force: true });
      }
      if (attempt + 1 >= attempts) {
        throw new Error('备份期间业务数据已变化，请在写入平稳时重试（已重试 ' + attempts + ' 次仍不稳定）');
      }
      sleepSync(1500);
    }
  } finally {
    for (const observer of observers) observer.db.close();
  }
}

function backup({ sqlite: sqliteSources, json: jsonSources, liveCheckpoint = null }) {
  fs.mkdirSync(backupsDir, { recursive: true });

  // 1) 主库 checkpoint 状态诊断：已在稳定性窗口之外完成（见 main 流程），避免自写导致误判。

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const target = uniqueDestination(backupsDir, 'app-' + stamp + '.sqlite');
  const assetsDir = target.replace(/\.sqlite$/i, '.assets');
  created.target = target;
  created.assetsDir = assetsDir;

  // 2) 在线备份 API 生成一致快照（含 WAL 已提交行）。
  const snapshotAt = new Date().toISOString();
  snapshotSqlite(dbPath, target);
  const main = verifySqliteSnapshot(target, 'app.sqlite');
  const mainBytes = fs.statSync(target).size;
  const mainSha256 = sha256File(target);

  // 3) 账号/账本 SQLite 与 JSON 域一并快照到同名 .assets/ 目录。
  fs.mkdirSync(assetsDir, { recursive: true });
  const companionSqlite = [];
  for (const source of sqliteSources) {
    const destination = uniqueDestination(assetsDir, artifactRelativePath(source));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    snapshotSqlite(source, destination);
    const verified = verifySqliteSnapshot(destination, path.basename(source));
    companionSqlite.push({
      source,
      file: path.relative(assetsDir, destination),
      bytes: fs.statSync(destination).size,
      sha256: sha256File(destination),
      ...verified,
    });
  }

  const companionJson = [];
  for (const source of jsonSources) {
    const destination = uniqueDestination(assetsDir, artifactRelativePath(source));
    const copied = copyJsonFile(source, destination);
    companionJson.push({ source, file: path.relative(assetsDir, destination), ...copied });
  }

  // 4) 清单：记录快照时点、行数校验结果与覆盖范围，便于恢复前核验。
  const manifest = {
    version: 1,
    snapshotAt,
    snapshotAtLocal: formatLocalTime(snapshotAt),
    completedAt: new Date().toISOString(),
    generatedAt: new Date().toISOString(),
    source: { root, dataDir, mainDatabase: dbPath, configuredStores: configuredStores() },
    main: { file: path.basename(target), bytes: mainBytes, sha256: mainSha256, ...main },
    checkpoint: { live: liveCheckpoint },
    companions: { sqlite: companionSqlite, json: companionJson },
  };
  return () => publishManifest(assetsDir, manifest);
}

function publishManifest(assetsDir, manifest) {
  const { snapshotAt, main, checkpoint, companions } = manifest;
  const { file, bytes: mainBytes, sha256: mainSha256 } = main;
  const liveCheckpoint = checkpoint.live;
  fs.writeFileSync(path.join(assetsDir, 'manifest.json.tmp'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
  fs.renameSync(path.join(assetsDir, 'manifest.json.tmp'), path.join(assetsDir, 'manifest.json'));
  console.log('快照时点 ' + snapshotAt + '（本地 ' + formatLocalTime(snapshotAt) + '）');
  console.log('备份完成 ' + file + ' (' + Math.round(mainBytes / 1024) + 'KB, batches='
    + (main.batches === null ? 'n/a' : main.batches) + ', tables=' + Object.keys(main.tables).length
    + ', rows=' + main.rows + ', 完整性=' + main.integrity + ')');
  console.log('快照校验通过：独立打开 integrity_check=' + main.integrity + '，恢复行数 batches='
    + (main.batches === null ? 'n/a' : main.batches) + '，sha256=' + mainSha256);
  if (!checkpointComplete(liveCheckpoint)) {
    console.log('主库 checkpoint 未完成（busy=' + liveCheckpoint.busy + ', log=' + liveCheckpoint.log
      + ', checkpointed=' + liveCheckpoint.checkpointed + '），快照由在线备份包含 WAL 已提交行生成');
  }
  const covered = [];
  for (const item of companions.sqlite) covered.push(item.file + '(行数=' + item.rows + ',完整性=' + item.integrity + ')');
  for (const item of companions.json) covered.push(item.file);
  if (covered.length > 0) {
    console.log('附加覆盖 ' + covered.join(', ') + ' -> ' + path.basename(assetsDir) + '/');
  }
  console.log('备份清单 ' + path.relative(root, path.join(assetsDir, 'manifest.json')));
}

if (!fs.existsSync(dbPath)) {
  console.error('缺少 ' + dbPath);
  process.exit(1);
}
try {
  // 诊断性 checkpoint 会写主库（TRUNCATE 合并 WAL），必须在稳定性观测窗口之外执行。
  const liveCheckpoint = auditLiveCheckpoint();
  withBackupDirectoryLock(backupsDir, () => {
    try {
      duringStableScope((files) => backup({ ...files, liveCheckpoint }));
    } catch (error) {
      if (created.target) {
        safeUnlink(created.target);
        fs.rmSync(created.assetsDir, { recursive: true, force: true });
      }
      throw error;
    }
    prune(keep);
  });
} catch (error) {
  console.error('备份或保留策略失败: ' + (error?.message || String(error)));
  process.exitCode = 1;
}
