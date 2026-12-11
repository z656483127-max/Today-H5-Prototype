// scripts/ops/repo-syntax-check.mjs —— 合并后语法门（2026-12-09 ccmeth，cc 踩坑表）
//
// 背景（真实事故，不是假想）：
//   · merge a1e3c7a 把冲突标记直接提交进 HEAD：scripts/ops/sync-demo.ps1 → PowerShell 解析 15 个语法错误，
//     发布/重启路径失效（报告 C:\todaycap\p0fix-部署断点线.md；PowerShell Parser 实测 15 errors）；
//   · package.json 曾两次残留冲突标记导致 JSON 不合法（DEV-PLAYBOOK §3 踩坑表）。
// 教训：合完只看「有没有 <<<<<<<」不够，JSON/ps1 必须真的解析一遍才算门。
//
// 本门（可单独跑；pre-commit 第一道；p5 内同测试 scripts/ops/repo-syntax.test.mjs）：
//   ① 全仓 tracked *.json 逐个 JSON.parse —— 冲突尾巴/尾逗号/缺括号全部当场红；
//   ② 全仓 tracked 文本文件扫行首冲突标记（<<<<<<< / ||||||| / >>>>>>>）—— 合并残留不留到解析阶段；
//   ③ 全仓 tracked *.ps1 用 PowerShell 的 [System.Management.Automation.Language.Parser]::ParseFile
//      只解析不执行（Windows 用与计划任务同一代 powershell.exe 5.1；找不到 PowerShell 的平台显式 skipped，
//      不假装通过——JSON/冲突标记两道门仍生效）。
//
// 用法：
//   node scripts/ops/repo-syntax-check.mjs [--root <dir>] [--json]
//   exit 0 = 全过（ps1 在无 PowerShell 平台为 skipped）；exit 1 = 有失败
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CONFLICT_MARKER_RE = /^(<{7}|>{7}|\|{7})(?:[ \t]|$)/;
const TEXT_SIZE_LIMIT = 4 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '.data', 'data', 'backups', 'tmp', 'npm-cache', 'rea']);

// tracked 文件清单：优先 git（含已暂存新文件；untracked WIP 不管），git 不可用时目录遍历降级。
export function listTrackedFiles(root = REPO_ROOT) {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (!r.error && r.status === 0) {
    const files = String(r.stdout || '').split('\0').filter(Boolean);
    if (files.length) return { ok: true, source: 'git', files };
  }
  const files = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const next = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(next); }
      else if (entry.isFile()) files.push(next);
    }
  };
  try { walk(''); } catch (error) { return { ok: false, source: 'walk', files: [], error: String((error && error.message) || error) }; }
  return { ok: true, source: 'walk', files };
}

// ① JSON 合法性：全仓 tracked *.json 逐个 JSON.parse（只容忍 UTF-8 BOM，其余一律报）。
export function scanJsonFiles(absPaths) {
  const failures = [];
  for (const file of absPaths) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { failures.push({ file, error: 'unreadable: ' + String((error && error.message) || error) }); continue; }
    const normalized = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    try { JSON.parse(normalized); } catch (error) { failures.push({ file, error: String((error && error.message) || error).slice(0, 240) }); }
  }
  return { checked: absPaths.length, failures };
}

// ② 冲突标记：扫全部 tracked 文本文件行首（二进制/超大跳过并计入 skipped）。
export function scanConflictMarkers(absPaths) {
  const failures = [];
  let checked = 0;
  let skipped = 0;
  for (const file of absPaths) {
    let buf;
    try { buf = fs.readFileSync(file); } catch (error) { failures.push({ file, line: 0, text: 'unreadable: ' + String((error && error.message) || error) }); continue; }
    if (buf.length > TEXT_SIZE_LIMIT || buf.includes(0)) { skipped += 1; continue; } // 超大/二进制：不按文本判
    checked += 1;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (CONFLICT_MARKER_RE.test(lines[i])) failures.push({ file, line: i + 1, text: lines[i].slice(0, 80) });
    }
  }
  return { checked, skipped, failures };
}

// 找可用的 PowerShell：Windows 优先 powershell.exe（5.1，与计划任务同代引擎），否则 pwsh；Linux 上 pwsh 可选。
export function findPowerShell() {
  const candidates = process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe', 'pwsh'] : ['pwsh', 'powershell'];
  for (const command of candidates) {
    const r = spawnSync(command, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', timeout: 20000 });
    if (!r.error && r.status === 0) return command;
  }
  return null;
}

// 交给 PowerShell 的解析脚本：逐文件 ParseFile（只解析不执行），输出 `路径|错误数|首条错误`。
const PS1_PARSER_SCRIPT = [
  'param([Parameter(Mandatory = $true)][string]$ListPath)',
  "$ErrorActionPreference = 'Stop'",
  'try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch {}',
  "$paths = @(Get-Content -LiteralPath $ListPath -Encoding UTF8 | Where-Object { $_ -ne '' })",
  'foreach ($p in $paths) {',
  '  $tokens = $null',
  '  $errors = $null',
  '  try {',
  '    [System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$tokens, [ref]$errors) | Out-Null',
  '    $count = @($errors).Count',
  "    $first = ''",
  '    if ($count -gt 0) { $first = [string]@($errors)[0].Message }',
  "    Write-Output ('{0}|{1}|{2}' -f $p, $count, ($first -replace '\\r?\\n', ' '))",
  '  } catch {',
  "    Write-Output ('{0}|{1}|{2}' -f $p, 1, ('parser error: ' + $_.Exception.Message))",
  '  }',
  '}',
].join('\n');

// ③ ps1 语法：全仓 tracked *.ps1 走 PowerShell Parser。无 PowerShell → skipped:true（不伪造通过）。
export function scanPs1Syntax(absPaths, { command = findPowerShell(), timeoutMs = 120000 } = {}) {
  if (!absPaths.length) return { skipped: false, command: command || null, checked: 0, failures: [] };
  if (!command) return { skipped: true, reason: 'PowerShell 不可用（非 Windows 且无 pwsh）：ps1 Parser 未实测', command: null, checked: 0, failures: [] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-syntax-'));
  try {
    const listPath = path.join(dir, 'ps1-list.txt');
    const scriptPath = path.join(dir, 'parse-ps1.ps1');
    fs.writeFileSync(listPath, absPaths.join('\n'), 'utf8');
    fs.writeFileSync(scriptPath, PS1_PARSER_SCRIPT, 'utf8');
    const args = ['-NoProfile', '-NonInteractive', ...(process.platform === 'win32' ? ['-ExecutionPolicy', 'Bypass'] : []), '-File', scriptPath, '-ListPath', listPath];
    const r = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    if (r.error) return { skipped: false, command, checked: absPaths.length, failures: [{ file: '<powershell>', errors: null, first: 'spawn 失败：' + String(r.error.message || r.error) }] };
    const rows = String(r.stdout || '').split(/\r?\n/).filter(Boolean).map((line) => {
      const parts = line.split('|');
      const count = Number(parts[1]);
      if (parts.length < 2 || !Number.isFinite(count)) return null;
      return { file: parts[0], count, first: parts.slice(2).join('|') };
    }).filter(Boolean);
    const failures = rows.filter((row) => row.count > 0).map((row) => ({ file: row.file, errors: row.count, first: row.first }));
    if (rows.length !== absPaths.length) {
      failures.push({ file: '<powershell>', errors: null, first: '解析结果条数不符：' + rows.length + '/' + absPaths.length + '；stderr=' + String(r.stderr || '').slice(0, 300) });
    }
    return { skipped: false, command, status: r.status, checked: absPaths.length, failures };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响判定 */ }
  }
}

// 汇总门：合并后「JSON 全合法 + 无冲突标记 + ps1 全可解析」一次跑完，返回可序列化结果（报告/CI/测试共用）。
export function runRepoSyntaxCheck({ root = REPO_ROOT } = {}) {
  const list = listTrackedFiles(root);
  const abs = (rel) => path.join(root, rel);
  const jsonFiles = list.files.filter((f) => /\.json$/i.test(f)).map(abs);
  const ps1Files = list.files.filter((f) => /\.ps1$/i.test(f)).map(abs);
  const json = scanJsonFiles(jsonFiles);
  const markers = scanConflictMarkers(list.files.map(abs));
  const ps1 = scanPs1Syntax(ps1Files);
  const ok = list.ok && json.failures.length === 0 && markers.failures.length === 0 && (ps1.skipped || ps1.failures.length === 0);
  return {
    ok, root, source: list.source, tracked: list.files.length,
    ...(list.ok ? {} : { error: list.error }),
    json: { checked: json.checked, failures: json.failures },
    markers: { checked: markers.checked, skipped: markers.skipped, failures: markers.failures },
    ps1: { checked: ps1.checked, skipped: ps1.skipped, ...(ps1.reason ? { reason: ps1.reason } : {}), ...(ps1.command ? { command: ps1.command } : {}), failures: ps1.failures },
  };
}

// ---- CLI（pre-commit / 人工） ----
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const rootAt = args.indexOf('--root');
  const root = rootAt >= 0 && args[rootAt + 1] ? path.resolve(args[rootAt + 1]) : REPO_ROOT;
  const summary = runRepoSyntaxCheck({ root });
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const rel = (file) => { try { return path.relative(root, file) || file; } catch { return file; } };
    console.log('[repo-syntax] tracked=' + summary.tracked + ' json=' + summary.json.checked + ' markers=' + summary.markers.checked + ' ps1=' + summary.ps1.checked);
    for (const f of summary.json.failures) console.error('  JSON FAIL     ' + rel(f.file) + ': ' + f.error);
    for (const f of summary.markers.failures) console.error('  CONFLICT MARK ' + rel(f.file) + ':' + f.line + '  ' + f.text);
    if (summary.ps1.skipped) console.warn('  PS1 SKIPPED   ' + summary.ps1.reason);
    for (const f of summary.ps1.failures) console.error('  PS1 FAIL      ' + rel(f.file) + ' errors=' + f.errors + '  ' + f.first);
    if (!summary.source || summary.source !== 'git') console.warn('  WARN: git 不可用，已退化为目录遍历（source=' + summary.source + '）');
    console.log(summary.ok ? 'SYNTAX OK' : 'SYNTAX FAILED');
  }
  process.exitCode = summary.ok ? 0 : 1;
}
