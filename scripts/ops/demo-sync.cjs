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

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('--')) throw new Error('无法识别的参数: ' + token);
    const key = token.slice(2);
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
  throw new Error('未知命令: ' + String(command) + '（支持 list/copy/verify/release/match）');
}

if (require.main === module) {
  try {
    const result = runCli(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(JSON.stringify({ ok: false, error: String(error && error.message ? error.message : error) }) + '\n');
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
  runCli,
};
