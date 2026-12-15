// demo-sync.cjs —— 主仓 tracked 文件 → demo 同步器（sync-demo.ps1 的 docs/evals 段 + 发布留痕校验共用）
//
// 为什么单独有这个文件（2026-12-07 部署留痕/中文路径修复）：
//   手工部署脚本用 `git ls-files` 默认输出（core.quotepath=true）时，非 ASCII 路径会被
//   转义成 C 风格八进制串，例如：
//     "docs/plan/\345\206\205\346\265\213\345\274\200\345\205\263\345\200\274-20261207.md"
//   直接把这个字符串拼成磁盘路径必然找不到文件 → 52 个中文/带圈号文件名的 docs/evals
//   从来不进 demo（其中 2 个是 ③④/⑤⑥ 这类带圈号文件名）。
//   本模块强制 `git -c core.quotepath=false ls-files -z` 并用 NUL 切分，路径全程按原始
//   UTF-8 字符串处理（Node 原生支持），从根上消除引号/转义问题。
//
// 也提供发布留痕解析：从 3803 启动日志解析 [tomorrow-release] 的 version，
// 供 sync-demo.ps1 在重启后校验"线上 banner 的版本 == 本次构建的 commit"。
//
// 发布版本口径（2026-12-15 修正 7 vs 8 位误报）：
//   · runtime app/api/health/release.cjs 固定输出 TOMORROW_BUILD_SHA 的前 7 位
//     （validVersion 接受 7–40 位 hex，releaseState 里 slice(0, 7)），如 fae71d3；
//   · 部署脚本的 BUILD_SHA 来自 `git rev-parse --short HEAD`，本仓库对象数多，git 自动
//     把它加长到 8 位，如 fae71d3b；写进 .env.local 的 TOMORROW_BUILD_SHA 也是 8 位；
//   · 因此不能用 7 位 banner 与 8 位 short 做全等比较。校验规则（releaseVersionMatches）：
//       banner version 必须是 7–40 位小写 hex，且与 expected(BUILD_SHA) 互为前缀（较短者 ≥7 位）。
//     'unknown'、过短、非 hex、首 7 位不一致 → 一律 ok=false / exit 1（fail-closed）。
//   · `release` 输出字段保持旧契约 {ok,found,version,expected,object} 不变（旧测试冻结）；
//     `match` 子命令输出 {ok,version,expected,match,object}，供预检/自测与人工核对。
//
// CLI（stdout 只输出一行 ASCII JSON，供 PowerShell ConvertFrom-Json 使用）：
//   node scripts/ops/demo-sync.cjs list   --root <repo> [--dirs docs,evals]
//   node scripts/ops/demo-sync.cjs copy   --root <repo> --dest <demo> [--dirs docs,evals]
//   node scripts/ops/demo-sync.cjs verify --root <repo> --dest <demo> [--dirs docs,evals]
//   node scripts/ops/demo-sync.cjs release --log <view-out.log> [--expect <short-sha>]
//   node scripts/ops/demo-sync.cjs match --version <banner-version> --expect <short-sha>
// 失败 = exit 1（fail-closed），JSON 里 ok=false 并带 error。
'use strict';

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DIRS = ['docs', 'evals'];
// git 引号残留特征：以 " 开头，或出现 \NNN 八进制转义（正则字面量刻意不用反斜杠转义写法）
const OCTAL_ESCAPE = new RegExp('\\\\[0-7]{3}');

function splitDirs(value) {
  const dirs = String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
  return dirs.length > 0 ? dirs : DEFAULT_DIRS;
}

function isNonAscii(relPath) {
  return /[^\x00-\x7F]/.test(relPath);
}

// 列出主仓被 git 跟踪的 docs/evals 文件（仓库相对路径，'/' 分隔，原始 UTF-8）。
function listTracked(root, dirs = DEFAULT_DIRS) {
  if (!Array.isArray(dirs) || dirs.length === 0) throw new Error('dirs 不能为空');
  const result = spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', 'ls-files', '-z', '--', ...dirs], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderr = result.stderr ? result.stderr.toString('utf8').trim() : '';
    throw new Error('git ls-files 失败: ' + stderr);
  }
  const files = result.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((p) => p.replace(/\\/g, '/'));
  const quoted = files.filter((p) => p.startsWith('"') || OCTAL_ESCAPE.test(p));
  if (quoted.length > 0) {
    throw new Error('git ls-files 输出仍是引号/八进制转义形式（core.quotepath=false 未生效）: ' + quoted.slice(0, 3).join(', '));
  }
  return files;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function trackedToDiskPath(base, relPath) {
  return path.join(base, ...relPath.split('/'));
}

// 逐文件比对/复制；复制后全量复核（缺文件或哈希不一致 = ok:false，调用方 fail-closed）。
function copyTracked({ root, dest, files }) {
  const summary = {
    ok: false, total: files.length, copied: 0, unchanged: 0, nonAscii: 0, verified: 0,
    missing: [], mismatched: [],
  };
  for (const rel of files) {
    const src = trackedToDiskPath(root, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      summary.missing.push(rel);
      continue;
    }
    if (isNonAscii(rel)) summary.nonAscii += 1;
    const srcHash = sha256(src);
    const dst = trackedToDiskPath(dest, rel);
    const unchanged = fs.existsSync(dst) && fs.statSync(dst).isFile() && sha256(dst) === srcHash;
    if (unchanged) {
      summary.unchanged += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    summary.copied += 1;
  }
  const verification = verifyTracked({ root, dest, files });
  summary.verified = verification.verified;
  summary.missing = verification.missing;
  summary.mismatched = verification.mismatched;
  summary.ok = summary.missing.length === 0 && summary.mismatched.length === 0;
  return summary;
}

function verifyTracked({ root, dest, files }) {
  const missing = [];
  const mismatched = [];
  let verified = 0;
  for (const rel of files) {
    const src = trackedToDiskPath(root, rel);
    const dst = trackedToDiskPath(dest, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) { missing.push(rel); continue; }
    if (!fs.existsSync(dst) || !fs.statSync(dst).isFile()) { missing.push(rel); continue; }
    if (sha256(src) !== sha256(dst)) { mismatched.push(rel); continue; }
    verified += 1;
  }
  return { verified, missing, mismatched };
}

// 从 3803 启动日志里取最后一条 [tomorrow-release] {...} 的 version（发布留痕校验口径）。
function releaseVersion(logPath) {
  if (!fs.existsSync(logPath)) return { found: false, version: null };
  const text = fs.readFileSync(logPath, 'utf8');
  const matches = [...text.matchAll(/\[tomorrow-release\]\s*(\{[^\n]*\})/g)];
  if (matches.length === 0) return { found: false, version: null };
  try {
    const state = JSON.parse(matches[matches.length - 1][1]);
    return { found: true, version: typeof state.version === 'string' ? state.version : null };
  } catch {
    return { found: false, version: null, malformed: true };
  }
}

const RELEASE_VERSION_RE = /^[0-9a-f]{7,40}$/;

function normalizeReleaseVersion(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// runtime banner version 与构建 SHA 是否指向同一提交（7 位前缀 / 8 位 short / 40 位 full 均可对齐）。
// 规则：两者都必须是 7–40 位小写 hex，且较短者是较长者的前缀（较短者至少 7 位）。
function releaseVersionMatches(version, expected) {
  const banner = normalizeReleaseVersion(version);
  const want = normalizeReleaseVersion(expected);
  if (!RELEASE_VERSION_RE.test(banner) || !RELEASE_VERSION_RE.test(want)) return false;
  const shorter = banner.length <= want.length ? banner : want;
  const longer = banner.length <= want.length ? want : banner;
  return longer.startsWith(shorter);
}

// ---------------------------------------------------------------------------
// P0-3 / H2：部署增量删除（仓库删除清单） + 同步快照（2026-12-15）
//
// 背景：sync-demo.ps1 历史只复制不删除。仓库删除/回退（如 B3 → 父提交）后，DST 里旧
//   app/admin/config、app/admin/ops、app/api/admin/config、server/tomorrow/{contracts/adminTunables.js,
//   runtimeOverrides.js,application/adminConfig.js} 等仍会保留并继续被 Next 服务。
//
// 保守策略（只删除有据可查的代码文件，绝不碰运行数据）：
//   ① 只处理同步目录 public/server/app/lib/scripts/frontend 内的文件（根文件 middleware.js 等不在此机制内）；
//   ② 只有「已被仓库删除」的文件才进删除清单，来源二选一（可同时）：
//        a) 上一次同步快照（deploy-sync-snapshot.json）里 tracked:true 的文件（默认机制，带 sha256）；
//        b) 上一次成功部署 manifest 的 source.head 里 git 跟踪的对应目录文件（回退/首次启用兜底，无 sha256）。
//      快照/部署清单都不存在（首轮）→ 不删除任何东西（保留首轮安全；B0 workspace 特判仍独立生效）。
//   ③ 明确保护运行产物/用户数据/配置（即使出现在清单里也跳过）：任意层的 data/backups/downloads/
//      view-data/view-authn/logs/node_modules/.next/.git，server/tomorrow/generate/artifacts/**，
//      .env*、*.log、*.sqlite*、*.db*、*.bak*、*.tmp、*.pid、admin-runtime-overrides.json（含 .lock/.corrupt-*）。
//   ④ DST 文件若与快照记录的 sha256 不一致（被本地改过）→ 跳过并写 skipped 原因（不覆盖人工修改）；
//      只删普通文件（lstat isFile），不跟随/不删 symlink/目录。
//   ⑤ 删除前写 UTF-8 报告（report），删除失败 → ok:false、PS 在 build/重启前 exit 1；
//      --dry-run 只出清单不删。
//   ⑥ 快照在 sync 复制+清理之后、build 之前写入：记录「本次真的复制到 DST 的文件 + tracked 标记 + 源 sha256」。
//      即使随后 build 失败，回退后下一次 sync 也能据快照删除已复制但仓库不再有的文件。
// ---------------------------------------------------------------------------
const SYNC_DIRS = Object.freeze(['public', 'server', 'app', 'lib', 'scripts', 'frontend']);
const SNAPSHOT_OBJECT = 'deploy-sync-snapshot';
const SNAPSHOT_VERSION = 1;
const SYNC_SKIP_SEGMENTS = new Set(['node_modules', '.next', 'data', 'backups']);
const PRUNE_PROTECTED_SEGMENTS = new Set([
  'node_modules', '.next', '.git', 'data', 'backups', 'downloads', 'view-data', 'view-authn', 'logs',
]);

function toAsciiJson(value) {
  return JSON.stringify(value).replace(/[^\x00-\x7F]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

function parseSyncDirs(value) {
  const list = String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
  const dirs = list.length > 0 ? list : SYNC_DIRS.slice();
  for (const dir of dirs) {
    if (!SYNC_DIRS.includes(dir)) throw new Error('--dirs 只允许同步目录 ' + SYNC_DIRS.join(',') + '，收到: ' + dir);
  }
  return [...new Set(dirs)];
}

// 与 sync-demo.ps1 复制跳过规则一致：node_modules / .next / data / backups（任意层）。
function isSyncSkipped(rel) {
  return String(rel).replaceAll('\\', '/').split('/').some((seg) => SYNC_SKIP_SEGMENTS.has(seg));
}

// 删除保护（防御纵深；与仓库是否 tracked 无关，命中即绝不删除）。
function isPruneProtected(rel) {
  const norm = String(rel || '').replaceAll('\\', '/').replace(/^\.\//, '');
  const segs = norm.split('/');
  if (segs.some((seg) => PRUNE_PROTECTED_SEGMENTS.has(seg))) return true;
  if (/(^|\/)generate\/artifacts(\/|$)/.test(norm)) return true;
  if (/(^|\/)\.env(?:\.|$)/.test(norm)) return true;
  if (/(^|\/)admin-runtime-overrides\.json(?:\.|$)/.test(norm)) return true;
  const base = segs[segs.length - 1] || '';
  if (/\.(?:log|sqlite|sqlite3|db|db-wal|db-shm|tmp|pid)$/i.test(base)) return true;
  if (/\.bak(?:[^/]*)?$/i.test(base)) return true;
  return false;
}

function isSafePruneRel(rel, dirs) {
  const norm = String(rel || '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!norm || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return false;
  const segs = norm.split('/');
  if (segs.includes('..') || segs.length < 2) return false;
  return dirs.includes(segs[0]);
}

function walkSourceSyncFiles({ root, dirs }) {
  const out = [];
  const walk = (absDir, relDir) => {
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = relDir ? relDir + '/' + entry.name : entry.name;
      if (isSyncSkipped(rel)) continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  for (const dir of dirs) walk(path.join(root, ...dir.split('/')), dir);
  return out.sort();
}

function listTrackedForDirs({ root, dirs }) {
  return listTracked(root, dirs)
    .filter((rel) => dirs.includes(rel.split('/')[0]) && !isSyncSkipped(rel) && isSafePruneRel(rel, dirs));
}

function readJsonFile(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) };
  } catch (error) {
    return { ok: false, error: error && error.code === 'ENOENT' ? 'missing' : 'unreadable-or-invalid-json' };
  }
}

function loadSnapshot(snapshotPath, dirs = SYNC_DIRS) {
  if (!snapshotPath || !fs.existsSync(snapshotPath)) return { ok: true, exists: false, files: {}, error: null };
  const parsed = readJsonFile(snapshotPath);
  if (!parsed.ok) return { ok: false, exists: true, files: {}, error: parsed.error };
  const doc = parsed.value;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.object !== SNAPSHOT_OBJECT
    || doc.schemaVersion !== SNAPSHOT_VERSION || !doc.files || typeof doc.files !== 'object' || Array.isArray(doc.files)) {
    return { ok: false, exists: true, files: {}, error: 'invalid-shape' };
  }
  const files = {};
  for (const [rel, meta] of Object.entries(doc.files)) {
    if (!isSafePruneRel(rel, dirs) || isPruneProtected(rel)) continue;
    files[rel] = {
      sha256: meta && typeof meta.sha256 === 'string' && /^[0-9a-f]{64}$/.test(meta.sha256) ? meta.sha256 : null,
      tracked: !!(meta && meta.tracked === true),
    };
  }
  return { ok: true, exists: true, files, error: null };
}

function readDeployManifestHead(manifestPath) {
  if (!manifestPath || !fs.existsSync(manifestPath)) return { head: null, error: null };
  const parsed = readJsonFile(manifestPath);
  if (!parsed.ok) return { head: null, error: 'manifest-' + parsed.error };
  const doc = parsed.value;
  const head = doc && doc.source && typeof doc.source.head === 'string' ? doc.source.head.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{7,40}$/.test(head)) return { head: null, error: 'manifest-invalid-head' };
  return { head, error: null };
}

function listTrackedAtCommit({ root, head, dirs }) {
  const result = spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', head, '--', ...dirs], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) return { ok: false, files: [], error: String(result.error.message || result.error) };
  if (result.status !== 0) return { ok: false, files: [], error: 'git-exit-' + result.status };
  const files = String(result.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    .map((line) => line.replaceAll('\\', '/'))
    .filter((rel) => isSafePruneRel(rel, dirs) && !isSyncSkipped(rel) && !isPruneProtected(rel));
  return { ok: true, files, error: null };
}

function writeJsonFile(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

function runPrune({
  root, dest, dirs = SYNC_DIRS, snapshotPath = '', manifestPath = '', reportPath = '', dryRun = false, now = Date.now,
} = {}) {
  if (!root || !dest) throw new Error('prune 需要 --root 与 --dest');
  const dirList = parseSyncDirs(dirs);
  const sourceFiles = walkSourceSyncFiles({ root, dirs: dirList });
  const sourceSet = new Set(sourceFiles);
  const snapshot = loadSnapshot(snapshotPath, dirList);
  const manifest = readDeployManifestHead(manifestPath);
  let trackedAtHead = [];
  let gitWarning = null;
  if (manifest.head) {
    const tree = listTrackedAtCommit({ root, head: manifest.head, dirs: dirList });
    if (tree.ok) trackedAtHead = tree.files;
    else gitWarning = tree.error;
  }
  const candidates = new Map(); // rel -> { file, origins:[], sha256 }
  const skipped = [];
  const addCandidate = (rel, origin, sha256) => {
    if (!isSafePruneRel(rel, dirList)) { skipped.push({ file: rel, reason: 'outside-sync-dirs-or-unsafe' }); return; }
    if (isPruneProtected(rel)) { skipped.push({ file: rel, reason: 'protected-runtime-or-user-data' }); return; }
    if (sourceSet.has(rel)) return; // 仓库仍有该文件 → 不是删除对象
    const existing = candidates.get(rel);
    if (existing) {
      if (!existing.origins.includes(origin)) existing.origins.push(origin);
      if (!existing.sha256 && sha256) existing.sha256 = sha256;
      return;
    }
    candidates.set(rel, { file: rel, origins: [origin], sha256: sha256 || null });
  };
  // a) 上一次同步快照：只认 tracked:true 且当时确实同步过的文件。
  for (const [rel, meta] of Object.entries(snapshot.files)) {
    if (!meta.tracked) {
      if (!sourceSet.has(rel)) skipped.push({ file: rel, reason: 'untracked-in-snapshot' });
      continue;
    }
    addCandidate(rel, 'sync-snapshot', meta.sha256);
  }
  // b) 上一次部署 manifest 的 commit：git 跟踪的目录文件（首次启用/回退兜底）。
  for (const rel of trackedAtHead) addCandidate(rel, 'deploy-manifest@' + (manifest.head || '').slice(0, 7), null);

  const missingInDest = [];
  const wouldDelete = [];
  const deleted = [];
  const deleteErrors = [];
  const destResolved = path.resolve(dest);
  const list = [...candidates.values()].sort((a, b) => a.file.localeCompare(b.file));
  for (const candidate of list) {
    const rel = candidate.file;
    const dstFile = path.resolve(destResolved, ...rel.split('/'));
    if (!dstFile.startsWith(destResolved + path.sep)) {
      skipped.push({ file: rel, reason: 'path-escape' });
      continue;
    }
    let stat;
    try { stat = fs.lstatSync(dstFile); } catch (error) {
      if (error && error.code === 'ENOENT') { missingInDest.push(rel); continue; }
      deleteErrors.push({ file: rel, error: 'lstat-failed' });
      continue;
    }
    if (!stat.isFile()) { skipped.push({ file: rel, reason: 'not-a-regular-file' }); continue; }
    if (dryRun) { wouldDelete.push(rel); continue; }
    if (candidate.origins.includes('sync-snapshot')) {
      if (!candidate.sha256) { skipped.push({ file: rel, reason: 'snapshot-hash-missing' }); continue; }
      let actualHash = '';
      try { actualHash = sha256(dstFile); } catch { deleteErrors.push({ file: rel, error: 'hash-failed' }); continue; }
      if (actualHash !== candidate.sha256) { skipped.push({ file: rel, reason: 'modified-since-snapshot' }); continue; }
    }
    try {
      fs.rmSync(dstFile, { force: true });
      deleted.push(rel);
    } catch (error) {
      deleteErrors.push({ file: rel, error: String((error && error.code) || (error && error.message) || error) });
    }
  }
  const report = {
    object: 'deploy-prune-report',
    generatedAt: new Date(now()).toISOString(),
    dryRun: Boolean(dryRun),
    source: { root, head: manifest.head, sourceFileCount: sourceFiles.length },
    dest,
    dirs: dirList,
    baseline: {
      snapshot: { path: snapshotPath || null, exists: snapshot.exists, ok: snapshot.ok, error: snapshot.error, fileCount: Object.keys(snapshot.files).length },
      deployManifest: { path: manifestPath || null, head: manifest.head, error: manifest.error || gitWarning, trackedAtHead: trackedAtHead.length },
    },
    candidates: list,
    wouldDelete,
    deleted,
    missingInDest,
    skipped,
    deleteErrors,
    summary: {
      candidates: list.length,
      deleted: deleted.length,
      wouldDelete: wouldDelete.length,
      skipped: skipped.length,
      missingInDest: missingInDest.length,
      deleteErrors: deleteErrors.length,
    },
    note: '只删除仓库已删除且在快照/deploy-manifest 中可证的 tracked 代码文件；运行数据/用户数据/配置受保护；首轮无基线时不删除。',
  };
  let reportWriteError = null;
  if (reportPath) {
    try { writeJsonFile(reportPath, report); } catch { reportWriteError = 'report-write-failed'; }
  }
  const ok = deleteErrors.length === 0 && !reportWriteError;
  return {
    ok,
    dryRun: Boolean(dryRun),
    object: 'demo-prune-summary',
    candidates: list.length,
    deleted: deleted.length,
    wouldDelete: wouldDelete.length,
    skipped: skipped.length,
    missingInDest: missingInDest.length,
    errors: deleteErrors.length,
    snapshotExists: snapshot.exists,
    snapshotOk: snapshot.ok,
    snapshotError: snapshot.error,
    deployHead: manifest.head,
    deployManifestError: manifest.error || gitWarning,
    report: reportPath || null,
    reportWriteError,
    deleteErrors,
    reportObject: report,
  };
}

function runSnapshot({ root, dirs = SYNC_DIRS, snapshotPath = '', now = Date.now } = {}) {
  if (!root || !snapshotPath) throw new Error('snapshot 需要 --root 与 --snapshot');
  const dirList = parseSyncDirs(dirs);
  const files = walkSourceSyncFiles({ root, dirs: dirList });
  const tracked = new Set(listTrackedForDirs({ root, dirs: dirList }));
  const entries = {};
  for (const rel of files) {
    const abs = path.join(root, ...rel.split('/'));
    entries[rel] = { sha256: sha256(abs), tracked: tracked.has(rel) };
  }
  let sourceHead = null;
  const rev = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  if (!rev.error && rev.status === 0) {
    const head = String(rev.stdout || '').trim();
    if (/^[0-9a-f]{40}$/i.test(head)) sourceHead = head.toLowerCase();
  }
  const doc = {
    object: SNAPSHOT_OBJECT,
    schemaVersion: SNAPSHOT_VERSION,
    updatedAt: new Date(now()).toISOString(),
    sourceHead,
    dirs: dirList,
    counts: { files: files.length, tracked: Object.values(entries).filter((entry) => entry.tracked).length },
    note: '每次 sync 复制+清理后、build 前写入：记录本次同步的源码文件 + tracked 标记 + 源 sha256；下次 prune 仅删除 tracked:true 且仓库已删除的文件，并校验 DST 未被本地修改。',
    files: entries,
  };
  writeJsonFile(snapshotPath, doc);
  return {
    ok: true, object: 'demo-sync-snapshot', snapshot: snapshotPath, sourceHead,
    files: files.length, tracked: doc.counts.tracked,
  };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('--')) throw new Error('无法识别的参数: ' + token);
    const key = token.slice(2);
    // 布尔开关（不消耗下一个参数）：prune --dry-run
    if (key === 'dry-run') { opts[key] = 'true'; continue; }
    const value = rest[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error('参数缺少值: ' + token);
    opts[key] = value;
    i += 1;
  }
  return { command, opts };
}

function requireOpt(opts, name) {
  if (!opts[name]) throw new Error('缺少参数 --' + name);
  return opts[name];
}

function runCli(argv) {
  const { command, opts } = parseArgs(argv);
  if (command === 'list') {
    const files = listTracked(requireOpt(opts, 'root'), splitDirs(opts.dirs));
    return { ok: true, total: files.length, nonAscii: files.filter(isNonAscii).length };
  }
  if (command === 'copy') {
    const root = requireOpt(opts, 'root');
    const dest = requireOpt(opts, 'dest');
    return { ...copyTracked({ root, dest, files: listTracked(root, splitDirs(opts.dirs)) }), object: 'demo-sync-summary' };
  }
  if (command === 'verify') {
    const root = requireOpt(opts, 'root');
    const dest = requireOpt(opts, 'dest');
    const files = listTracked(root, splitDirs(opts.dirs));
    const result = verifyTracked({ root, dest, files });
    return { ok: result.missing.length === 0 && result.mismatched.length === 0, total: files.length, ...result, object: 'demo-sync-verify' };
  }
  if (command === 'release') {
    const logPath = requireOpt(opts, 'log');
    const expected = opts.expect || null;
    const result = releaseVersion(logPath);
    // 旧契约字段保持不变（{ok,found,version,expected,object}）；7 位 banner vs 8 位 short 由 releaseVersionMatches 对齐。
    const ok = result.found && typeof result.version === 'string'
      && (expected === null || releaseVersionMatches(result.version, expected));
    return { ok, found: result.found, version: result.version, expected, object: 'demo-release-version' };
  }
  if (command === 'match') {
    const version = requireOpt(opts, 'version');
    const expected = requireOpt(opts, 'expect');
    const ok = releaseVersionMatches(version, expected);
    let match = null;
    if (ok) match = normalizeReleaseVersion(version) === normalizeReleaseVersion(expected) ? 'exact' : 'prefix';
    return { ok, version, expected, match, object: 'demo-release-match' };
  }
  if (command === 'prune') {
    const result = runPrune({
      root: requireOpt(opts, 'root'),
      dest: requireOpt(opts, 'dest'),
      dirs: opts.dirs || SYNC_DIRS.join(','),
      snapshotPath: opts.snapshot || '',
      manifestPath: opts['deploy-manifest'] || '',
      reportPath: opts.report || '',
      dryRun: opts['dry-run'] === 'true',
    });
    const { reportObject, ...summary } = result;
    return summary;
  }
  if (command === 'snapshot') {
    return runSnapshot({
      root: requireOpt(opts, 'root'),
      dirs: opts.dirs || SYNC_DIRS.join(','),
      snapshotPath: requireOpt(opts, 'snapshot'),
    });
  }
  throw new Error('未知命令: ' + String(command) + '（支持 list/copy/verify/release/match/prune/snapshot）');
}

if (require.main === module) {
  try {
    const result = runCli(process.argv.slice(2));
    // prune/snapshot 的摘要可能含报告路径等；统一转纯 ASCII JSON，确保 PowerShell 5.1 & node 读取安全。
    process.stdout.write(toAsciiJson(result) + '\n');
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(toAsciiJson({ ok: false, error: String(error && error.message ? error.message : error) }) + '\n');
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_DIRS,
  listTracked,
  splitDirs,
  isNonAscii,
  sha256,
  copyTracked,
  verifyTracked,
  releaseVersion,
  RELEASE_VERSION_RE,
  normalizeReleaseVersion,
  releaseVersionMatches,
  SYNC_DIRS,
  SNAPSHOT_OBJECT,
  SNAPSHOT_VERSION,
  parseSyncDirs,
  isSyncSkipped,
  isPruneProtected,
  walkSourceSyncFiles,
  listTrackedForDirs,
  loadSnapshot,
  readDeployManifestHead,
  listTrackedAtCommit,
  runPrune,
  runSnapshot,
  runCli,
};
