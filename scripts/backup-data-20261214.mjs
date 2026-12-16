#!/usr/bin/env node
// 工作域第二轮 · P0-6 内测运维：一致性数据备份（2026-12-14）
//
// 做法：
//   · SQLite（按文件头 "SQLite format 3\0" 识别，不限扩展名）：只读源 + `VACUUM INTO` 生成单文件一致快照
//     （包含源库 WAL 里已提交的事务）；对每个快照跑 `PRAGMA integrity_check` 并统计各表行数写进 manifest。
//     - 源库此刻有 -wal/-shm 伴随文件（活跃写入者）：直接对只读连接 VACUUM INTO，不新建/不修改源文件；
//     - 源库没有 -wal/-shm（已停写/已 checkpoint）：先把主库文件复制到系统临时 staging 目录，再从 staging
//       VACUUM INTO —— 避免 SQLite 只读打开 WAL 模式库时在源目录新建 -shm/-wal（保证不写源目录）。
//   · 其他普通文件：逐字节复制到 <out>/files/<相对路径>；.json 文件复制后做 JSON.parse 校验（避免读到半截写入，
//     失败会短暂重试后显式报错）；记录 sha256/字节数并回读校验。
//   · 源目录的 SQLite 伴随文件（-wal/-shm/-journal）不复制（VACUUM INTO 快照已含已提交数据），在 manifest.excluded 说明。
//   · 输出：<out>/manifest.json（文件清单、sha256、大小、sqlite 的 integrity_check 结果与逐表行数、排除项、告警）。
//
// 用法：
//   node scripts/backup-data-20261214.mjs --out <备份目录> [--source <数据目录>] [--allow-production-source] [--json]
//   node scripts/backup-data-20261214.mjs --verify-backup <备份目录> [--json]
//   node scripts/backup-data-20261214.mjs --verify-restored <备份目录> --target <恢复目录> [--json]
//   --source 默认：环境变量 STORE_DATA_DIR；未设时用仓库 data 目录。
//   安全护栏：默认拒绝把 C:\todaycap（及其子目录）作为 source，除非显式 --allow-production-source；
//             拒绝把 --out 放在 source 内或 C:\todaycap 内（本脚本永远不往生产数据目录写东西）；
//             --out 必须是新目录或空目录。
// 本脚本只读 source，不写 source（sqlite/json 均如此），不删旧备份，不联网。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRODUCTION_SOURCE = path.resolve('C:\\todaycap');
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'binary');
const JSON_RETRIES = 4;
const SNAPSHOT_RETRIES = 3;

function usage() {
  return [
    '用法: node scripts/backup-data-20261214.mjs --out <备份目录> [--source <数据目录>] [--allow-production-source] [--json]',
    '      node scripts/backup-data-20261214.mjs --verify-backup <备份目录> [--json]',
    '      node scripts/backup-data-20261214.mjs --verify-restored <备份目录> --target <恢复目录> [--json]',
    '',
    '  --source <dir>             数据目录；默认 $env:STORE_DATA_DIR，未设则 <仓库>/data',
    '  --out <dir>               备份输出目录（必须不存在或为空；不得位于 source 或 C:\\todaycap 内）',
    '  --allow-production-source 允许 source 为 C:\\todaycap（本轮演练不使用；只读打开，但仍不写生产目录）',
    '  --verify-backup <dir>     不备份，只按 manifest 复核已有备份的 sha256/大小/sqlite integrity/行数',
    '  --verify-restored <dir>   按备份的 manifest 复核已还原的数据目录（需同时给 --target <恢复目录>）',
    '  --target <dir>            --verify-restored 的恢复目录',
    '  --json                    只输出 JSON 摘要',
    '  --help, -h                显示本帮助',
  ].join('\n');
}

function fail(message, code = 1) {
  const error = new Error(message);
  error.exitCode = code;
  throw error;
}

function parseArgs(argv) {
  const opts = { source: null, out: null, allowProductionSource: false, verifyBackup: null, verifyRestored: null, target: null, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const take = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) fail('参数 ' + arg + ' 缺少值', 2);
      i += 1;
      return value;
    };
    if (arg === '--source') opts.source = take();
    else if (arg === '--out') opts.out = take();
    else if (arg === '--allow-production-source') opts.allowProductionSource = true;
    else if (arg === '--verify-backup') opts.verifyBackup = take();
    else if (arg === '--verify-restored') opts.verifyRestored = take();
    else if (arg === '--target') opts.target = take();
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else fail('未知参数: ' + arg + '\n\n' + usage(), 2);
  }
  return opts;
}

// Windows 下大小写不敏感；两边都 path.resolve + toLowerCase 后比较。
function fold(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
function within(root, target) {
  const rel = path.relative(fold(root), fold(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function sqlString(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}
function toPosix(rel) {
  return rel.split(path.sep).join('/');
}
function isSqliteFile(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    const n = fs.readSync(fd, head, 0, 16, 0);
    return n === 16 && head.equals(SQLITE_MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

// 递归收集 source 下所有普通文件与排除项（不跟随符号链接，避免逃出 source）。
function collectSource(source) {
  const files = [];
  const excluded = [];
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) { excluded.push({ path: childRel, reason: 'symlink-not-followed' }); continue; }
      if (entry.isDirectory()) { walk(abs, childRel); continue; }
      if (!entry.isFile()) { excluded.push({ path: childRel, reason: 'not-a-regular-file' }); continue; }
      files.push({ rel: childRel, abs, name: entry.name });
    }
  };
  walk(source, '');
  const sqlite = new Set();
  for (const file of files) if (isSqliteFile(file.abs)) sqlite.add(file.rel);
  const sidecarOf = (rel) => {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (rel.endsWith(suffix) && sqlite.has(rel.slice(0, -suffix.length))) return rel.slice(0, -suffix.length);
    }
    return null;
  };
  return { files, excluded, sqlite, sidecarOf };
}

function openReadOnly(file) {
  const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;
  if (!DatabaseSync) fail('当前 Node.js 没有 node:sqlite（需 >=22.3）');
  return new DatabaseSync(file, { readOnly: true });
}

function sqliteIntegrity(db) {
  const rows = db.prepare('PRAGMA integrity_check').all().map((row) => String(Object.values(row)[0]));
  const tables = [];
  let totalRows = 0;
  for (const entry of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
    const name = String(entry.name);
    const count = Number(db.prepare('SELECT COUNT(*) AS n FROM "' + name.replace(/"/g, '""') + '"').get().n);
    tables.push({ name, rows: count });
    totalRows += count;
  }
  return { rows, tables, totalRows };
}

// 从源库（或其停写时的 staging 副本）做 VACUUM INTO 一致性快照 -> 再对快照跑 integrity_check。
function snapshotSqlite(sourceFile, targetFile) {
  const wal = sourceFile + '-wal';
  const shm = sourceFile + '-shm';
  const hasSidecar = fs.existsSync(wal) || fs.existsSync(shm);
  let readFrom = sourceFile;
  let stagingDir = null;
  if (!hasSidecar) {
    // 停写态：主库文件已自洽；复制到系统临时目录再只读打开，避免 SQLite 在源目录新建 -shm/-wal。
    stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-data-stage-'));
    const staged = path.join(stagingDir, 'source.sqlite');
    let stable = false;
    for (let attempt = 1; attempt <= SNAPSHOT_RETRIES; attempt += 1) {
      const before = fs.statSync(sourceFile, { bigint: true });
      fs.copyFileSync(sourceFile, staged);
      const after = fs.statSync(sourceFile, { bigint: true });
      if (before.size === after.size && before.mtimeNs === after.mtimeNs) { stable = true; break; }
      if (attempt < SNAPSHOT_RETRIES) sleepSync(120 * attempt);
    }
    if (!stable) fail('源库在复制到 staging 期间持续变化，无法取得一致快照: ' + sourceFile);
    readFrom = staged;
  }
  let lastError = null;
  try {
    for (let attempt = 1; attempt <= SNAPSHOT_RETRIES; attempt += 1) {
      let db = null;
      try {
        db = openReadOnly(readFrom);
        db.exec('VACUUM INTO ' + sqlString(targetFile));
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        try { fs.rmSync(targetFile, { force: true }); } catch { /* ignore */ }
        const busy = error && (Number(error.errcode) === 5 || Number(error.errcode) === 6 || /busy|locked/i.test(String(error.message)));
        if (!busy || attempt === SNAPSHOT_RETRIES) break;
        sleepSync(200 * attempt);
      } finally {
        if (db) { try { db.close(); } catch { /* ignore */ } }
      }
    }
    if (lastError) throw lastError;
  } finally {
    if (stagingDir) { try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }

  // 独立打开快照：integrity_check 必须为 ok；统计逐表行数。
  let db = null;
  try {
    db = openReadOnly(targetFile);
    const integrity = sqliteIntegrity(db);
    if (integrity.rows.length !== 1 || integrity.rows[0] !== 'ok') {
      fail('快照 integrity_check 失败: ' + targetFile + ' :: ' + integrity.rows.join('; '));
    }
    const journalMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? 'unknown');
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (fs.existsSync(targetFile + suffix)) fail('快照不是单文件（残留 ' + suffix + '）: ' + targetFile);
    }
    return {
      integrity_check: integrity.rows,
      journalMode,
      rowCounts: Object.fromEntries(integrity.tables.map((table) => [table.name, table.rows])),
      tableCount: integrity.tables.length,
      rowCountTotal: integrity.totalRows,
    };
  } finally {
    if (db) { try { db.close(); } catch { /* ignore */ } }
  }
}

function copyRegularFile(sourceFile, targetFile, expectJson) {
  let lastError = null;
  for (let attempt = 1; attempt <= (expectJson ? JSON_RETRIES : 1); attempt += 1) {
    const bytes = fs.readFileSync(sourceFile);
    if (expectJson) {
      try { JSON.parse(bytes.toString('utf8')); } catch (error) {
        lastError = error;
        if (attempt < JSON_RETRIES) { sleepSync(80 * attempt); continue; }
        fail('JSON 文件无法解析（可能在写入中/已损坏）: ' + sourceFile + ' :: ' + error.message);
      }
    }
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const readBack = fs.readFileSync(targetFile);
    if (readBack.length !== bytes.length || createHash('sha256').update(readBack).digest('hex') !== sha256) {
      fail('回读校验失败: ' + targetFile);
    }
    return { size: bytes.length, sha256 };
  }
  throw lastError;
}

function sourceFingerprint(source) {
  const out = new Map();
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      const abs = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) walk(abs, childRel);
        else if (entry.isFile()) {
          const st = fs.statSync(abs);
          out.set(childRel, st.size + ':' + st.mtimeMs);
        }
      } catch { /* 文件在扫描时被删：忽略 */ }
    }
  };
  walk(source, '');
  return out;
}

function backup(opts) {
  const defaultSource = process.env.STORE_DATA_DIR || path.join(REPO_ROOT, 'data');
  const source = path.resolve(opts.source || defaultSource);
  if (!opts.out) fail('缺少 --out <备份目录>\n\n' + usage(), 2);
  const out = path.resolve(opts.out);

  // 护栏先于任何读/写。
  // 12-16 修：非 Windows 上 path.resolve('C:\\todaycap\\x') 会变成「当前目录/C:\todaycap\x」这一个奇怪的目录名，
  // within() 判不出来 → 护栏失效、真的在仓库根下写出备份。这里对原始参数按 Windows 写法再判一次。
  const winProd = (raw) => /^c:[\\/]+todaycap([\\/]|$)/i.test(String(raw || '').trim());
  if (winProd(opts.out)) fail('拒绝把 --out 写进 C:\\todaycap 生产目录: ' + opts.out, 2);
  if (winProd(opts.source || defaultSource) && !opts.allowProductionSource) {
    fail('拒绝把生产数据目录 C:\\todaycap 作为 source（当前: ' + (opts.source || defaultSource) + '）。本轮不跑生产；确需只读备份请显式加 --allow-production-source。', 2);
  }
  if (within(PRODUCTION_SOURCE, source) && !opts.allowProductionSource) {
    fail('拒绝把生产数据目录 C:\\todaycap 作为 source（当前: ' + source + '）。本轮不跑生产；确需只读备份请显式加 --allow-production-source。', 2);
  }
  if (within(source, out)) fail('拒绝把 --out 放进 source 内（备份不得写入源数据目录）: ' + out, 2);
  if (within(PRODUCTION_SOURCE, out)) fail('拒绝把 --out 写进 C:\\todaycap 生产目录: ' + out, 2);
  if (fold(source) === fold(out)) fail('--source 与 --out 不能是同一目录', 2);
  let st;
  try { st = fs.statSync(source); } catch { fail('source 不存在或不可读: ' + source, 2); }
  if (!st.isDirectory()) fail('source 不是目录: ' + source, 2);
  if (fs.existsSync(out)) {
    if (!fs.statSync(out).isDirectory()) fail('--out 已存在且不是目录: ' + out, 2);
    if (fs.readdirSync(out).length > 0) fail('--out 目录非空（为防覆盖旧备份，请换新目录或清空后重试）: ' + out, 2);
  }

  const startedAt = new Date().toISOString();
  const sourceBefore = sourceFingerprint(source);
  fs.mkdirSync(path.join(out, 'files'), { recursive: true });
  fs.mkdirSync(path.join(out, 'sqlite'), { recursive: true });

  const collected = collectSource(source);
  const entries = [];
  const excluded = collected.excluded.slice();
  const warnings = [];
  let fileBytes = 0;

  for (const file of collected.files) {
    const base = collected.sidecarOf(file.rel);
    if (base !== null) {
      excluded.push({ path: file.rel, reason: 'sqlite-sidecar (VACUUM INTO snapshot already contains committed WAL data)' });
      continue;
    }
    if (collected.sqlite.has(file.rel)) {
      const target = path.join(out, 'sqlite', ...file.rel.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const info = snapshotSqlite(file.abs, target);
      const size = fs.statSync(target).size;
      const sha256 = sha256File(target);
      fileBytes += size;
      entries.push({ path: file.rel, kind: 'sqlite', backupPath: 'sqlite/' + file.rel, size, sha256, sqlite: info });
    } else {
      const target = path.join(out, 'files', ...file.rel.split('/'));
      const info = copyRegularFile(file.abs, target, file.name.toLowerCase().endsWith('.json'));
      fileBytes += info.size;
      entries.push({ path: file.rel, kind: 'file', backupPath: 'files/' + file.rel, size: info.size, sha256: info.sha256 });
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  excluded.sort((a, b) => a.path.localeCompare(b.path));

  // 源目录在备份期间是否被改动（活跃写入时可能出现；只告警不失败 —— SQLite 快照本身已一致）。
  const sourceAfter = sourceFingerprint(source);
  for (const [rel, stamp] of sourceBefore) {
    if (!sourceAfter.has(rel)) warnings.push('source-changed-during-backup: removed ' + rel);
    else if (sourceAfter.get(rel) !== stamp) warnings.push('source-changed-during-backup: modified ' + rel);
  }
  for (const rel of sourceAfter.keys()) if (!sourceBefore.has(rel)) warnings.push('source-changed-during-backup: added ' + rel);

  // 发布前整体复核一次：每个备份文件大小/sha256 与 manifest 草稿一致，sqlite 快照仍在且 integrity ok。
  for (const entry of entries) {
    const target = path.join(out, ...entry.backupPath.split('/'));
    if (!fs.existsSync(target) || fs.statSync(target).size !== entry.size || sha256File(target) !== entry.sha256) {
      fail('备份复核失败（大小/sha256 不一致）: ' + entry.path);
    }
  }
  const manifest = {
    version: 1,
    generator: 'scripts/backup-data-20261214.mjs',
    createdAt: new Date().toISOString(),
    startedAt,
    source,
    out,
    mode: 'consistent-sqlite-snapshot+vacuum-into',
    summary: {
      fileCount: entries.filter((e) => e.kind === 'file').length,
      sqliteCount: entries.filter((e) => e.kind === 'sqlite').length,
      totalFiles: entries.length,
      totalBytes: fileBytes,
      sqliteRowCountTotal: entries.filter((e) => e.kind === 'sqlite').reduce((sum, e) => sum + e.sqlite.rowCountTotal, 0),
      excludedCount: excluded.length,
      warningCount: warnings.length,
    },
    files: entries,
    excluded,
    warnings,
    verification: { allHashesMatch: true, checkedAt: new Date().toISOString() },
  };
  const manifestFile = path.join(out, 'manifest.json');
  const tmp = manifestFile + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
  fs.renameSync(tmp, manifestFile);
  return { ok: true, out, source, manifestFile, summary: manifest.summary, warnings };
}

// --verify-backup：只读复核已有备份（不读取/不要求 source）。
function verifyBackup(backupDirRaw, json) {
  const backupDir = path.resolve(backupDirRaw);
  const manifestFile = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) fail('找不到 manifest.json: ' + manifestFile, 2);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.files)) fail('manifest 形状不支持: ' + manifestFile, 2);
  const errors = [];
  let filesChecked = 0;
  let sqliteChecked = 0;
  let rowCountTotal = 0;
  for (const entry of manifest.files) {
    try {
      const target = path.join(backupDir, ...String(entry.backupPath || '').split('/'));
      if (!within(backupDir, target)) { errors.push(entry.path + ': backupPath 越出备份目录'); continue; }
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) { errors.push(entry.path + ': 备份文件缺失'); continue; }
      const size = fs.statSync(target).size;
      if (size !== entry.size) errors.push(entry.path + ': 大小不一致 ' + size + ' != ' + entry.size);
      const sha256 = sha256File(target);
      if (sha256 !== entry.sha256) errors.push(entry.path + ': sha256 不一致');
      if (entry.kind === 'sqlite') {
        let db = null;
        try {
          db = openReadOnly(target);
          const integrity = sqliteIntegrity(db);
          if (integrity.rows.length !== 1 || integrity.rows[0] !== 'ok') errors.push(entry.path + ': integrity_check=' + integrity.rows.join('; '));
          const recorded = entry.sqlite && entry.sqlite.rowCounts ? entry.sqlite.rowCounts : {};
          const actual = Object.fromEntries(integrity.tables.map((t) => [t.name, t.rows]));
          if (JSON.stringify(recorded) !== JSON.stringify(actual)) errors.push(entry.path + ': 表行数与 manifest 不一致');
          rowCountTotal += integrity.totalRows;
        } catch (error) {
          errors.push(entry.path + ': sqlite 打开失败 ' + String(error && error.message));
        } finally {
          if (db) { try { db.close(); } catch { /* ignore */ } }
        }
        sqliteChecked += 1;
      }
      filesChecked += 1;
    } catch (error) {
      errors.push(entry.path + ': ' + String(error && error.message));
    }
  }
  const result = { ok: errors.length === 0, backupDir, filesChecked, sqliteChecked, rowCountTotal, errors };
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log((result.ok ? 'verify ok' : 'verify FAILED') + ': ' + filesChecked + ' files (' + sqliteChecked + ' sqlite, ' + rowCountTotal + ' rows) <- ' + backupDir);
    for (const error of errors) console.error(' - ' + error);
  }
  if (!result.ok) process.exitCode = 1;
  return result;
}

// --verify-restored：按备份包 manifest 复核“已还原到 target 的数据目录”。
// 备份布局是 <out>/files/<rel> + <out>/sqlite/<rel>；还原后两处都落在 <target>/<rel>。
function verifyRestored(backupDirRaw, targetDirRaw, json) {
  if (!targetDirRaw) fail('--verify-restored 需同时给 --target <恢复目录>', 2);
  const backupDir = path.resolve(backupDirRaw);
  const targetDir = path.resolve(targetDirRaw);
  const manifestFile = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) fail('找不到 manifest.json: ' + manifestFile, 2);
  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) fail('恢复目录不存在或不是目录: ' + targetDir, 2);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.files)) fail('manifest 形状不支持: ' + manifestFile, 2);
  const errors = [];
  let filesChecked = 0;
  let sqliteChecked = 0;
  let rowCountTotal = 0;
  for (const entry of manifest.files) {
    try {
      const target = path.join(targetDir, ...String(entry.path || '').split('/'));
      if (!within(targetDir, target)) { errors.push(entry.path + ': 目标路径越出恢复目录'); continue; }
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) { errors.push(entry.path + ': 恢复后文件缺失'); continue; }
      const size = fs.statSync(target).size;
      if (size !== entry.size) errors.push(entry.path + ': 大小不一致 ' + size + ' != ' + entry.size);
      const sha256 = sha256File(target);
      if (sha256 !== entry.sha256) errors.push(entry.path + ': sha256 不一致');
      if (entry.kind === 'sqlite') {
        // 残留的旧 -wal/-shm 可能盖过快照或让 SQLite 拒绝打开：必须报错（还原前应移走/删除）。
        for (const suffix of ['-wal', '-shm', '-journal']) {
          const sidecar = target + suffix;
          if (fs.existsSync(sidecar) && fs.statSync(sidecar).size > 0) errors.push(entry.path + ': 恢复目录残留非空 ' + suffix + '（请先移走旧库伴随文件再启动）');
        }
        let db = null;
        try {
          db = openReadOnly(target);
          const integrity = sqliteIntegrity(db);
          if (integrity.rows.length !== 1 || integrity.rows[0] !== 'ok') errors.push(entry.path + ': integrity_check=' + integrity.rows.join('; '));
          const recorded = entry.sqlite && entry.sqlite.rowCounts ? entry.sqlite.rowCounts : {};
          const actual = Object.fromEntries(integrity.tables.map((t) => [t.name, t.rows]));
          if (JSON.stringify(recorded) !== JSON.stringify(actual)) errors.push(entry.path + ': 表行数与 manifest 不一致');
          rowCountTotal += integrity.totalRows;
        } catch (error) {
          errors.push(entry.path + ': sqlite 打开失败 ' + String(error && error.message));
        } finally {
          if (db) { try { db.close(); } catch { /* ignore */ } }
        }
        sqliteChecked += 1;
      }
      filesChecked += 1;
    } catch (error) {
      errors.push(entry.path + ': ' + String(error && error.message));
    }
  }
  const result = { ok: errors.length === 0, mode: 'verify-restored', backupDir, targetDir, filesChecked, sqliteChecked, rowCountTotal, errors };
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log((result.ok ? 'restore verify ok' : 'restore verify FAILED') + ': ' + filesChecked + ' files (' + sqliteChecked + ' sqlite, ' + rowCountTotal + ' rows) -> ' + targetDir);
    for (const error of errors) console.error(' - ' + error);
  }
  if (!result.ok) process.exitCode = 1;
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(usage()); return; }
  if (opts.verifyBackup) { verifyBackup(opts.verifyBackup, opts.json); return; }
  if (opts.verifyRestored) { verifyRestored(opts.verifyRestored, opts.target, opts.json); return; }
  const result = backup(opts);
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log('backup ok: ' + result.summary.totalFiles + ' files (' + result.summary.sqliteCount + ' sqlite, '
      + result.summary.sqliteRowCountTotal + ' rows, ' + result.summary.totalBytes + ' bytes) -> ' + result.out);
    console.log('manifest: ' + result.manifestFile);
    for (const warning of result.warnings) console.warn('warning: ' + warning);
  }
}

try {
  await main();
} catch (error) {
  console.error('backup failed: ' + String((error && error.message) || error));
  process.exitCode = error && Number.isInteger(error.exitCode) ? error.exitCode : 1;
}
