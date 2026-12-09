// scripts/ops/repo-syntax.test.mjs —— 合并后语法门验收（2026-12-09 ccmeth，cc 踩坑表）
//
// 合同：
//   ① 正例（本仓）：tracked *.json 全部 parse、无冲突标记、*.ps1 Parser 0 错误（真实门，不是只测函数）；
//   ② 负例（必须抓到）：坏 JSON / 冲突标记 / 坏 ps1 夹具 —— 门必须报错，防"门禁假绿"；
//   ③ 真实事故复现：历史 sync-demo.ps1（提交 771c523，冲突标记已提交进 HEAD）必须被 PowerShell Parser 抓到
//      （实测 15 errors，见 C:\todaycap\p0fix-部署断点线.md）；
//   ④ CLI 契约：坏夹具 root → exit 1；干净夹具 root → exit 0（.githooks/pre-commit 第一道依赖退出码）。
// 平台：ps1 只能在有 PowerShell 的机器实测（本机 Windows PowerShell 5.1，与计划任务同代引擎）；
//       无 PowerShell 平台显式 diagnostic 后通过（JSON / 冲突标记两道门仍全平台生效），不改变 p5 用例数。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const lib = await import(pathToFileURL(path.join(HERE, 'repo-syntax-check.mjs')).href);
const NODE = process.execPath;

const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'repo-syntax-test-'));
const write = (dir, name, content) => { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content, 'utf8'); return file; };

test('正例（本仓）：tracked JSON 全 parse、无冲突标记、ps1 全可解析', (t) => {
  const summary = lib.runRepoSyntaxCheck({ root: ROOT });
  assert.equal(summary.source, 'git', '仓库内应走 git ls-files');
  assert.ok(summary.tracked > 500, 'tracked 文件数可疑（' + summary.tracked + '）');
  assert.ok(summary.json.checked >= 100, 'JSON 文件数可疑（' + summary.json.checked + '）');
  assert.deepEqual(summary.json.failures, [], 'JSON 必须全合法：' + JSON.stringify(summary.json.failures.slice(0, 5)));
  assert.deepEqual(summary.markers.failures, [], '不允许合并残留冲突标记：' + JSON.stringify(summary.markers.failures.slice(0, 5)));
  // 「至少有 ps1」按 tracked 清单数，不按 checked：无 PowerShell 的平台 checked 恒 0（cc 12-09：Linux 上此处恒红）。
  assert.ok(lib.listTrackedFiles(ROOT).files.filter((f) => /\.ps1$/i.test(f)).length >= 1, '至少应有 scripts/ops/*.ps1');
  if (summary.ps1.skipped) { t.diagnostic(summary.ps1.reason + '（JSON/冲突标记门仍生效）'); return; }
  assert.ok(summary.ps1.checked >= 1, 'PowerShell 可用时应真解析到 ps1');
  assert.deepEqual(summary.ps1.failures, [], 'ps1 必须全部可解析：' + JSON.stringify(summary.ps1.failures.slice(0, 5)));
  assert.equal(summary.ok, true);
});

test('负例（必须抓到）：坏 JSON / 冲突标记夹具 → 门报错（防门禁假绿）', () => {
  const dir = mkTmp();
  try {
    const good = write(dir, 'good.json', JSON.stringify({ ok: true }));
    const truncated = write(dir, 'truncated.json', '{"a":1,');
    const conflictTail = write(dir, 'conflict.json', ['{', '  "a": 1,', '<<<<<<< HEAD', '  "b": 2', '=======', '  "b": 3', '>>>>>>> branch', '}'].join('\n'));
    const json = lib.scanJsonFiles([good, truncated, conflictTail]);
    assert.equal(json.checked, 3);
    assert.ok(json.failures.some((f) => f.file === truncated), '截断 JSON 必须报错');
    assert.ok(json.failures.some((f) => f.file === conflictTail), '含冲突标记的 JSON 必须报错（旧 package.json 事故形态）');
    assert.ok(json.failures.every((f) => f.file !== good), '合法 JSON 不得误报');
    const marked = write(dir, 'with-markers.txt', ['ok line', '<<<<<<< HEAD', 'ours', '>>>>>>> theirs', '||||||| base'].join('\n'));
    const markers = lib.scanConflictMarkers([good, marked]);
    assert.ok(markers.failures.some((f) => f.file === marked && f.line === 2), '冲突标记行必须被抓到并给行号');
    assert.equal(markers.failures.length, 3, '<<<<<<< / >>>>>>> / ||||||| 三行都要报（实测 ' + markers.failures.length + '）');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('负例（ps1）：冲突标记 ps1 必须报语法错误；真实事故 sync-demo.ps1@771c523 必须被 Parser 抓到', (t) => {
  const command = lib.findPowerShell();
  if (!command) { t.diagnostic('PowerShell 不可用：ps1 Parser 负例未实测（JSON/冲突标记门仍全平台生效）'); return; }
  const dir = mkTmp();
  try {
    const broken = write(dir, 'broken.ps1', ['<<<<<<< HEAD', "Write-Host 'a'", '=======', "Write-Host 'b'", '>>>>>>> branch'].join('\n'));
    const scan = lib.scanPs1Syntax([broken], { command });
    assert.equal(scan.skipped, false);
    assert.equal(scan.failures.length, 1, '坏 ps1 必须报 1 个失败文件');
    assert.ok(scan.failures[0].errors >= 1, 'Parser 必须给出语法错误数（实际 ' + scan.failures[0].errors + '）');
    // 真实事故复现：merge a1e3c7a 把冲突标记提交进 HEAD 的 sync-demo.ps1（PowerShell Parser 15 errors）——从历史取证
    const legacy = spawnSync('git', ['-C', ROOT, 'show', '771c523:scripts/ops/sync-demo.ps1'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (legacy.status !== 0 || !legacy.stdout) { t.diagnostic('历史提交 771c523 不可用，跳过真实事故复现（夹具负例已通过）'); return; }
    assert.ok(legacy.stdout.includes('<<<<<<<'), '取证失败：历史版本应含冲突标记');
    const legacyFile = write(dir, 'legacy-sync-demo.ps1', legacy.stdout);
    const legacyScan = lib.scanPs1Syntax([legacyFile], { command });
    assert.equal(legacyScan.skipped, false);
    assert.equal(legacyScan.failures.length, 1, '历史坏 ps1 必须被抓到');
    assert.ok(legacyScan.failures[0].errors >= 10, '历史版本应报 ≥10 个语法错误（实际 ' + legacyScan.failures[0].errors + '）');
    t.diagnostic('历史 sync-demo.ps1@771c523 Parser errors=' + legacyScan.failures[0].errors + '（与 p0fix 报告 15 一致）');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI 契约：坏夹具 root → exit 1；干净夹具 root → exit 0（pre-commit 第一道依赖退出码）', () => {
  const cli = path.join(HERE, 'repo-syntax-check.mjs');
  const badDir = mkTmp();
  const goodDir = mkTmp();
  try {
    write(badDir, 'broken.json', '{"a":');
    const bad = spawnSync(NODE, [cli, '--root', badDir, '--json'], { encoding: 'utf8', timeout: 120000 });
    assert.equal(bad.status, 1, '坏夹具必须 exit 1');
    const badSummary = JSON.parse(bad.stdout);
    assert.equal(badSummary.ok, false);
    assert.equal(badSummary.json.failures.length, 1);
    write(goodDir, 'ok.json', JSON.stringify({ ok: true }));
    write(goodDir, 'note.txt', 'plain text, no markers');
    const good = spawnSync(NODE, [cli, '--root', goodDir, '--json'], { encoding: 'utf8', timeout: 120000 });
    assert.equal(good.status, 0, '干净夹具必须 exit 0：' + (good.stderr || ''));
    assert.equal(JSON.parse(good.stdout).ok, true);
  } finally {
    fs.rmSync(badDir, { recursive: true, force: true });
    fs.rmSync(goodDir, { recursive: true, force: true });
  }
});
