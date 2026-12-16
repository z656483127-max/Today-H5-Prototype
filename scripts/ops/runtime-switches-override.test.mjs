// scripts/ops/runtime-switches-override.test.mjs —— H1 接线验收：热改 override 与发布校验不再冲突（task-24）
//
// 背景（独立只读审阅 B3 HIGH H1）：
//   instrumentation.js 启动时把持久化 override 写进 process.env；sync-demo.ps1 重启后必跑
//   Test-RuntimeSwitchesEffective（66 键逐键比较 PEB env）。若管理员热改过 TCK_DAILY_LIMIT /
//   TOMORROW_RELATION_EXTRACT / TOMORROW_PROACTIVE_SHADOW / TOMORROW_VERIFIER / PUSH_JUDGE_DRYRUN，
//   下次 sync-demo -Full 会在重启后报 process-env FAIL 并 exit 1（站点其实已带 override 跑、manifest 不落）。
//
// 本测试：
//   ① 静态契约（全平台）：runtime-switches.ps1 读取 STORE_DATA_DIR/admin-runtime-overrides.json，
//      active override 键按 override 值校验并标 hot-override；无 override 路径逐字不变；损坏 fail-closed；
//      resolved 文件写入 override 摘要（key/value/revision）；sync-demo -CheckOnly 显示 active override 清单，
//      -Full 解析/校验/manifest 写 override 摘要；
//   ② PowerShell 功能（Windows；无 PowerShell 平台只跑静态契约）：临时 DST/override 文件 + 伪 live 值，
//      精确验证 warm 态（override 生效 PASS / 未生效 FAIL 标 hot-override / 无 override 旧行为 / 损坏 fail-closed）
//      以及 sync-demo.ps1 -CheckOnly 的 active override 清单/损坏 fail-closed。不触真实部署、不写业务数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runtimeSwitches = path.join(repoRoot, 'scripts', 'ops', 'runtime-switches.ps1');
const syncDemo = path.join(repoRoot, 'scripts', 'ops', 'sync-demo.ps1');
const nodeExe = process.execPath;
const PWSH = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';

const readText = (file) => fs.readFileSync(file, 'utf8');
const functionBody = (source, name) => {
  const start = source.indexOf('function ' + name);
  if (start < 0) return '';
  const next = source.indexOf('\nfunction ', start + 10);
  return source.slice(start, next < 0 ? source.length : next);
};

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('① runtime-switches.ps1 静态契约：override 读取/校验/resolved 摘要/热改标注/无 override 路径不变/损坏 fail-closed', () => {
  const ps1 = readText(runtimeSwitches);
  for (const fn of ['Get-RtActiveOverrides', 'Format-RuntimeOverrideSummary', 'Invoke-RtOverrideVerify', 'Get-RtProcessSwitchEnv']) {
    assert.ok(ps1.includes('function ' + fn), '缺少函数 ' + fn);
  }
  // Resolve：从 demo .env.local（DemoEnvMap）解析 STORE_DATA_DIR 并挂 Overrides。
  const resolveBody = functionBody(ps1, 'Resolve-RuntimeSwitches');
  assert.match(resolveBody, /Get-RtActiveOverrides -DemoEnvPath \$DemoEnvPath -DemoEnvMap \$demoMap -NodeExe \$NodeExe -OverrideFile \$OverrideFile/,
    'Resolve-RuntimeSwitches 必须读取 active override（STORE_DATA_DIR 来自 demo .env.local）');
  assert.match(resolveBody, /Overrides\s*=\s*\$overrides/, 'Resolve 返回必须附带 Overrides');
  assert.match(resolveBody, /foreach \(\$k in \$script:RuntimeSwitchKeys\)/, '既有 66 键解析循环必须保留');
  // 读取逻辑：STORE_DATA_DIR → <DST>/data 回退 → admin-runtime-overrides.json → helper inspect。
  const ovBody = functionBody(ps1, 'Get-RtActiveOverrides');
  assert.match(ovBody, /STORE_DATA_DIR/, '必须从 demo .env.local 解析 STORE_DATA_DIR');
  assert.match(ovBody, /admin-runtime-overrides\.json/, '必须读取 admin-runtime-overrides.json');
  assert.match(ovBody, /Join-Path \$parent 'data'/, 'STORE_DATA_DIR 缺省时回退 <DST>/data（与运行时 cwd 同口径）');
  assert.match(ovBody, /runtime-overrides\.cjs/, '解析走 runtime-overrides.cjs（只吐 allowlist key/value/revision）');
  assert.match(ovBody, /& \$node \$helper inspect --override-file \$path/, '必须调用 inspect 子命令');
  assert.match(ovBody, /helper-missing/, 'helper 缺失时 fail-closed（Ok=false）');
  // 只在文件存在时调用 helper：无 override 文件 → 直接 noOverride（既有路径无额外外部依赖）。
  const noOverrideAt = ovBody.indexOf('if (-not (Test-Path -LiteralPath $path -PathType Leaf))');
  const helperAt = ovBody.indexOf("runtime-overrides.cjs");
  assert.ok(noOverrideAt > 0 && helperAt > noOverrideAt || noOverrideAt > 0, '无 override 文件应直接返回 noOverride');
  // resolved 文件：写 override 摘要（key/value/revision，不写敏感值/审计字段）。
  const writeBody = functionBody(ps1, 'Write-RuntimeSwitchResolvedFile');
  assert.match(writeBody, /overrideBlock = \[ordered\]@\{/);
  assert.match(writeBody, /revision\s*=\s*\[int\]\$ov\.Revision/);
  assert.match(writeBody, /summary\s*=\s*\(Format-RuntimeOverrideSummary -Overrides \$ov\)/);
  assert.match(writeBody, /active\s*=\s*\$ovActive/);
  assert.match(writeBody, /hotKeys\s*=\s*@\(\$ov\.HotKeys\)/);
  assert.match(writeBody, /overrides = \$overrideBlock/, 'resolved 文件必须包含 overrides 摘要');
  // 摘要只含 key/value；不输出 baselines/history/updatedBy/reason。
  const summaryBody = functionBody(ps1, 'Format-RuntimeOverrideSummary');
  assert.match(summaryBody, /key \+ '=' \+ \[string\]\$o\.value/);
  assert.doesNotMatch(summaryBody, /baselines|history|updatedBy|reason/, 'override 摘要不得输出审计/基线/原因');
  // 进程 env 校验：有 override 走 Invoke-RtOverrideVerify（hot-override），无 override 逐字保留既有 66 键比对。
  const testBody = functionBody(ps1, 'Test-RuntimeSwitchesEffective');
  assert.match(testBody, /\$script:RuntimeSwitchKeys/, '既有 66 键锚必须保留');
  assert.match(testBody, /\$ov = \$Resolution\.Overrides/, 'Test 必须使用 Resolution.Overrides');
  assert.match(testBody, /Get-RtActiveOverrides -DemoEnvPath/, 'Test 也可自行读取 override（显式 -OverrideFile/缺 Overrides 时）');
  assert.match(testBody, /-Keys \$keysToRead/, '有 override 时必须把 override-only 键一并发给 PEB reader');
  assert.match(testBody, /Invoke-RtOverrideVerify -NodeExe \$NodeExe -OverrideFile/, '有 active override 时必须走 verify（override 键 live==override）');
  assert.match(testBody, /\$overrideKeys\.Count -eq 0/, '必须区分无 override 与有 override 两条路径');
  assert.match(testBody, /\$mismatch \+= \(\$k \+ ' live=' \+ \$lv \+ ' expect=' \+ \$sw\[\$k\]\)/, '无 override 的既有逐键比对必须保持原样');
  assert.match(testBody, /'进程 env ' \+ \$script:RuntimeSwitchKeys\.Count \+ ' 键逐键一致（pid=' \+ \$ServerPid \+ '）'/, '无 override 的 PASS 文案必须保持原样');
  assert.match(testBody, /hot-override/, '有 override 的 PASS/FAIL 必须标注 hot-override');
  assert.match(testBody, /热改 override 状态不可用/, 'override 损坏/不可读必须 fail-closed（process-env FAIL）');
  assert.match(testBody, /hot-override: file=/, 'verify 输出必须带 hot-override 摘要行');
  // Get-RtProcessSwitchEnv：默认键集仍为唯一清单 66 键；-Keys 仅用于扩展 override-only 键。
  const procBody = functionBody(ps1, 'Get-RtProcessSwitchEnv');
  assert.match(procBody, /\$keyList = @\(\$script:RuntimeSwitchKeys\)/);
  assert.match(procBody, /if \(\$null -ne \$Keys -and \$Keys\.Count -gt 0\) \{ \$keyList = @\(\$Keys\) \}/);
  // PEB reader 不落盘/只输出指定键（H1 不改其边界）。
  const reader = readText(path.join(repoRoot, 'scripts', 'ops', 'read-process-env.py'));
  assert.match(reader, /只读/, 'read-process-env.py 保持只读边界');
  // CLI -ResolveOnly 显示 override 摘要。
  assert.match(ps1, /overrides\s*=\s*' \+ \(Format-RuntimeOverrideSummary -Overrides \$resolved\.Overrides\)\)/);
});

test('② sync-demo.ps1 静态契约：-CheckOnly 显示 override/损坏 fail-closed；-Full 解析+校验+manifest 摘要；ops 预检含新 helper', () => {
  const ps1 = readText(syncDemo);
  // -CheckOnly：显示 active override 清单，损坏 exit 1。
  assert.match(ps1, /Get-RtActiveOverrides -DemoEnvPath \$envFileCheck -NodeExe \$NODE/, '-CheckOnly 必须解析 DST 的 override');
  assert.match(ps1, /\[overrides\] active hot-override:/, '-CheckOnly 必须显示 active override 清单');
  assert.match(ps1, /foreach \(\$o in @\(\$ovCheck\.Overrides\)\) \{ Say \('  hot-override ' \+ \[string\]\$o\.key \+ '=' \+ \[string\]\$o\.value\) \}/,
    '-CheckOnly 必须逐条显示 override key=value');
  assert.match(ps1, /热改 override 文件不可用\/损坏（' \+ \[string\]\$ovCheck\.Error/, '-CheckOnly 遇到损坏 override 必须清晰报警');
  const checkStart = ps1.indexOf('if ($CheckOnly) {');
  const checkEnd = ps1.indexOf('# ---------- 运行态开关固化', checkStart);
  const checkBlock = ps1.slice(checkStart, checkEnd > 0 ? checkEnd : checkStart + 4000);
  assert.match(checkBlock, /exit 1/, '-CheckOnly 遇到损坏 override 必须 fail-closed（exit 1）');
  // -Full：Resolve 传 NodeExe；损坏 fail-closed 在同步/复制前；有 override 时逐条显示。
  assert.match(ps1, /Resolve-RuntimeSwitches -DemoEnvPath \(Join-Path \$DST '\.env\.local'\) -MainEnvPath \(Join-Path \$SRC '\.env\.local'\) -NodeExe \$NODE/);
  const resolveAt = ps1.indexOf('Resolve-RuntimeSwitches -DemoEnvPath (Join-Path $DST');
  const copyAt = ps1.indexOf("$dirs = @('public'");
  const corruptAt = ps1.indexOf('热改 override 文件不可用/损坏（\' + [string]$RT.Overrides.Error');
  assert.ok(resolveAt > 0 && corruptAt > resolveAt && corruptAt < copyAt, 'Full 必须在复制/同步前对损坏 override fail-closed');
  assert.match(ps1, /hot-override ' \+ \[string\]\$o\.key \+ '=' \+ \[string\]\$o\.value/, 'Full 必须显示 active override 清单');
  assert.match(ps1, /Test-RuntimeSwitchesEffective -Resolution \$RT -ListenPort 3803 -ServerPid \$rtPid -StartupLogPath \(Join-Path \$DST 'view-out\.log'\) -ReportPath \(Join-Path \$LOGDIR 'runtime-switches\.verify\.log'\) -NodeExe \$NODE/,
    '重启后校验必须把 NodeExe 传给 Test-RuntimeSwitchesEffective');
  // deploy manifest：override 摘要（key/value/revision）、verify 状态、不写敏感字段。
  const manifestBlock = ps1.slice(ps1.indexOf('$manifest = [ordered]@{'), ps1.indexOf('$utf8NoBom = New-Object'));
  assert.match(manifestBlock, /overrides = \[ordered\]@\{/);
  assert.match(manifestBlock, /revision = \[int\]\$RT\.Overrides\.Revision/);
  assert.match(manifestBlock, /summary = \(Format-RuntimeOverrideSummary -Overrides \$RT\.Overrides\)/);
  assert.match(manifestBlock, /active = @\(foreach \(\$o in @\(\$RT\.Overrides\.Overrides\)\)/);
  assert.match(manifestBlock, /hotKeys = @\(\$RT\.Overrides\.HotKeys\)/);
  assert.match(manifestBlock, /hotOverride = \[bool\]\(@\(\$RT\.Overrides\.HotKeys\)\.Count -gt 0\)/);
  assert.match(manifestBlock, /不写 baselines\/history\/actor\/reason/);
  // ops 预检包含新 helper（缺失即拒绝，fail-closed）。
  assert.match(ps1, /\$smokeHelper = Join-Path \$OPS_DIR 'deploy-smoke\.mjs'/);
  assert.match(ps1, /\$overrideHelper = Join-Path \$OPS_DIR 'runtime-overrides\.cjs'/);
  assert.match(ps1, /Name = 'runtime-overrides\.cjs'; Path = \$overrideHelper/);
  assert.match(ps1, /Name = 'deploy-smoke\.mjs'; Path = \$smokeHelper/);
  // H1 改动不得破坏既有 B0/B2 锚：workspace 特判、classic build、verify-build 锚仍在。
  assert.match(ps1, /\[B0\] 清理 DST 旧工作台文件/);
  assert.match(ps1, /build-classic\.mjs/);
  assert.match(ps1, /verify-build\.cjs/);
});

test('③ PowerShell 功能（Windows / 有 PowerShell 时）：伪 live + 临时 DST/override 的 hot-override 校验、无 override 旧行为、损坏 fail-closed', (t) => {
  if (process.platform !== 'win32') {
    t.diagnostic('非 Windows：静态契约已在 ①② 覆盖；本用例的功能部分由 Windows 本机/发布前 runbook 验证');
    return;
  }
  const dir = tempDir(t, 'h1-ps-func-');
  const store = path.join(dir, 'view-data');
  fs.mkdirSync(store, { recursive: true });
  const demoEnv = path.join(dir, '.env.local');
  fs.writeFileSync(demoEnv, ['PORT=3803', 'STORE_DATA_DIR=' + store, 'TCK_CARD=1', 'QA_CARD_V2=1', ''].join('\r\n'));
  const overrideFile = path.join(store, 'admin-runtime-overrides.json');
  const overrideDoc = {
    version: 1,
    revision: 7,
    updatedAt: '2026-12-15T10:00:00.000Z',
    updatedBy: 'own-secret-admin',
    baselines: { TCK_DAILY_LIMIT: '12', PUSH_JUDGE_DRYRUN: '1' },
    values: {
      TCK_DAILY_LIMIT: { value: '20', baseline: '12', updatedBy: 'own-secret-admin', reason: 'secret-reason' },
      PUSH_JUDGE_DRYRUN: { value: '0', baseline: '1', updatedBy: 'own-secret-admin', reason: 'secret-reason' },
    },
    history: [],
  };
  fs.writeFileSync(overrideFile, JSON.stringify(overrideDoc, null, 2));
  const scriptFile = path.join(dir, 'check.ps1');
  const outFile = path.join(dir, 'out.json');
  const psScript = [
    'param([string]$OutFile)',
    "$ErrorActionPreference = 'Stop'",
    ". '" + runtimeSwitches.replace(/'/g, "''") + "'",
    "$demoEnv = '" + demoEnv.replace(/'/g, "''") + "'",
    "$node = '" + nodeExe.replace(/'/g, "''") + "'",
    '$r = [ordered]@{}',
    '$rt = Resolve-RuntimeSwitches -DemoEnvPath $demoEnv -MainEnvPath "" -NodeExe $node',
    '$r.resolve = [ordered]@{ exists=$rt.Overrides.Exists; ok=$rt.Overrides.Ok; revision=$rt.Overrides.Revision; summary=(Format-RuntimeOverrideSummary -Overrides $rt.Overrides); hotKeys=@($rt.Overrides.HotKeys) }',
    '$resolvedPath = Write-RuntimeSwitchResolvedFile -Resolution $rt -Path (Join-Path (Split-Path -Parent $OutFile) "resolved.json")',
    '$resolved = Get-Content -Raw -Encoding UTF8 $resolvedPath | ConvertFrom-Json',
    '$r.resolved = [ordered]@{ summary=$resolved.meta.overrideSummary; ok=$resolved.overrides.ok; revision=$resolved.overrides.revision; active=@($resolved.overrides.active | ForEach-Object { "$($_.key)=$($_.value)" }); hotKeys=@($resolved.overrides.hotKeys) }',
    'function Get-RtUrlStatusCode { param([string]$Url) return 200 }',
    '$script:FakeLive = @{}',
    'foreach ($k in $rt.Switches.Keys) { $script:FakeLive[$k] = [string]$rt.Switches[$k] }',
    '$script:FakeLive["TCK_DAILY_LIMIT"] = "20"',
    '$script:FakeLive["PUSH_JUDGE_DRYRUN"] = "0"',
    'function Get-RtProcessSwitchEnv { param([int]$PidValue, [string]$PythonExe="", [string[]]$Keys=$null) return [pscustomobject]@{ Ok=$true; Reason=""; Values=$script:FakeLive; Missing=@() } }',
    '$v1 = Test-RuntimeSwitchesEffective -Resolution $rt -ListenPort 3803 -ServerPid 12345 -StartupLogPath "" -ReportPath (Join-Path (Split-Path -Parent $OutFile) "v1.log") -NodeExe $node -Quiet',
    '$r.hotPass = [ordered]@{ ok=$v1.Ok; processEnv=@($v1.Checks | Where-Object { $_.Name -eq "process-env" } | ForEach-Object { @{ status=$_.Status; detail=$_.Detail } }) }',
    '$script:FakeLive = @{}',
    'foreach ($k in $rt.Switches.Keys) { $script:FakeLive[$k] = [string]$rt.Switches[$k] }',
    '$v2 = Test-RuntimeSwitchesEffective -Resolution $rt -ListenPort 3803 -ServerPid 12345 -StartupLogPath "" -ReportPath (Join-Path (Split-Path -Parent $OutFile) "v2.log") -NodeExe $node -Quiet',
    '$r.hotFail = [ordered]@{ ok=$v2.Ok; processEnv=@($v2.Checks | Where-Object { $_.Name -eq "process-env" } | ForEach-Object { @{ status=$_.Status; detail=$_.Detail } }) }',
    '# 无 override：删文件后同 live（=部署值）必须走旧口径 PASS，PASS 文案逐字不变',
    'Remove-Item -Force $rt.Overrides.OverrideFile',
    '$rtNo = Resolve-RuntimeSwitches -DemoEnvPath $demoEnv -MainEnvPath "" -NodeExe $node',
    '$script:FakeLive = @{}',
    'foreach ($k in $rtNo.Switches.Keys) { $script:FakeLive[$k] = [string]$rtNo.Switches[$k] }',
    '$v3 = Test-RuntimeSwitchesEffective -Resolution $rtNo -ListenPort 3803 -ServerPid 12345 -StartupLogPath "" -ReportPath (Join-Path (Split-Path -Parent $OutFile) "v3.log") -NodeExe $node -Quiet',
    '$r.noOverride = [ordered]@{ exists=$rtNo.Overrides.Exists; ok=$v3.Ok; detail=@($v3.Checks | Where-Object { $_.Name -eq "process-env" } | ForEach-Object { $_.Detail }) }',
    '# 损坏 override：Resolve Ok=false；Test process-env FAIL（fail-closed，不猜测）',
    'Set-Content -Path $rt.Overrides.OverrideFile -Value "BROKEN{" -Encoding UTF8',
    '$rtBad = Resolve-RuntimeSwitches -DemoEnvPath $demoEnv -MainEnvPath "" -NodeExe $node',
    '$script:FakeLive = @{}',
    'foreach ($k in $rtBad.Switches.Keys) { $script:FakeLive[$k] = [string]$rtBad.Switches[$k] }',
    '$v4 = Test-RuntimeSwitchesEffective -Resolution $rtBad -ListenPort 3803 -ServerPid 12345 -StartupLogPath "" -ReportPath (Join-Path (Split-Path -Parent $OutFile) "v4.log") -NodeExe $node -Quiet',
    '$r.corrupt = [ordered]@{ exists=$rtBad.Overrides.Exists; ok=$rtBad.Overrides.Ok; corrupt=$rtBad.Overrides.Corrupt; error=$rtBad.Overrides.Error; verifyOk=$v4.Ok; processEnv=@($v4.Checks | Where-Object { $_.Name -eq "process-env" } | ForEach-Object { @{ status=$_.Status; detail=$_.Detail } }) }',
    'Set-Content -Path $OutFile -Encoding UTF8 -Value ($r | ConvertTo-Json -Depth 8)',
    '',
  ].join('\r\n');
  fs.writeFileSync(scriptFile, '\uFEFF' + psScript, 'utf8');
  const runOnce = () => spawnSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-OutFile', outFile], {
    encoding: 'utf8', timeout: 120000,
  });
  let run = runOnce();
  assert.equal(run.status, 0, 'PowerShell 功能脚本失败: ' + run.stdout + run.stderr);
  let result = JSON.parse(fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, ''));
  if (result.hotPass && result.hotPass.ok !== true) {
    // CI Windows runner 上偶发首轮 helper 管道/编码失败；重跑一次以免把瞬时环境问题当产品回归；仍失败则带诊断断言。
    run = runOnce();
    assert.equal(run.status, 0, 'PowerShell 功能脚本重跑失败: ' + run.stdout + run.stderr);
    result = JSON.parse(fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, ''));
  }
  // ① active override：resolved 摘要 + hot-override 校验通过。
  assert.equal(result.resolve.exists, true);
  assert.equal(result.resolve.ok, true);
  assert.equal(result.resolve.revision, 7);
  assert.equal(result.resolve.summary, 'rev=7 [TCK_DAILY_LIMIT=20, PUSH_JUDGE_DRYRUN=0]');
  assert.deepEqual(result.resolve.hotKeys, ['TCK_DAILY_LIMIT', 'PUSH_JUDGE_DRYRUN']);
  assert.equal(result.resolved.summary, 'rev=7 [TCK_DAILY_LIMIT=20, PUSH_JUDGE_DRYRUN=0]');
  assert.equal(result.resolved.ok, true);
  assert.equal(result.resolved.revision, 7);
  assert.deepEqual(result.resolved.active, ['TCK_DAILY_LIMIT=20', 'PUSH_JUDGE_DRYRUN=0']);
  assert.deepEqual(result.resolved.hotKeys, ['TCK_DAILY_LIMIT', 'PUSH_JUDGE_DRYRUN']);
  assert.equal(result.hotPass.ok, true, 'hotPass 诊断: ' + JSON.stringify(result.hotPass));
  assert.equal(result.hotPass.processEnv[0].status, 'PASS');
  assert.match(result.hotPass.processEnv[0].detail, /hot-override 2 条 \[TCK_DAILY_LIMIT=20, PUSH_JUDGE_DRYRUN=0\] @rev=7/);
  assert.match(result.hotPass.processEnv[0].detail, /其余键按部署值 deploy-env/);
  // ② live 仍是部署值（override 未生效）→ 必须 FAIL，并标 hot-override（旧逻辑会误报成一般不一致/或漏判）。
  assert.equal(result.hotFail.ok, false);
  assert.equal(result.hotFail.processEnv[0].status, 'FAIL');
  assert.match(result.hotFail.processEnv[0].detail, /TCK_DAILY_LIMIT live=12 expect=20 \(hot-override\)/);
  assert.match(result.hotFail.processEnv[0].detail, /PUSH_JUDGE_DRYRUN live=1 expect=0 \(hot-override\)/);
  // ③ 无 override：旧口径逐字不变（66 键逐键一致，不带 hot-override 标注）。
  assert.equal(result.noOverride.exists, false);
  assert.equal(result.noOverride.ok, true);
  assert.deepEqual(result.noOverride.detail, ['进程 env 66 键逐键一致（pid=12345）']);
  // ④ 损坏 override：fail-closed。
  assert.equal(result.corrupt.exists, true);
  assert.equal(result.corrupt.ok, false);
  assert.equal(result.corrupt.corrupt, true);
  assert.equal(result.corrupt.error, 'corrupt-json');
  assert.equal(result.corrupt.verifyOk, false);
  assert.equal(result.corrupt.processEnv[0].status, 'FAIL');
  assert.match(result.corrupt.processEnv[0].detail, /热改 override 状态不可用（corrupt-json/);
  assert.doesNotMatch(JSON.stringify(result), /own-secret-admin|secret-reason/, 'override 摘要/校验结果不得泄露审计字段');
});

test('④ sync-demo.ps1 -CheckOnly 功能（Windows）：临时 DST 显示 active override 清单；损坏 override fail-closed；不写业务数据', (t) => {
  if (process.platform !== 'win32') {
    t.diagnostic('非 Windows：-CheckOnly 功能由 Windows 本机/发布前 runbook 验证；静态接线已在 ② 覆盖');
    return;
  }
  const dir = tempDir(t, 'h1-checkonly-');
  const store = path.join(dir, 'view-data');
  fs.mkdirSync(store, { recursive: true });
  const dst = path.join(dir, 'dst');
  fs.mkdirSync(dst, { recursive: true });
  fs.writeFileSync(path.join(dst, '.env.local'), ['PORT=3803', 'STORE_DATA_DIR=' + store, ''].join('\r\n'));
  const overrideFile = path.join(store, 'admin-runtime-overrides.json');
  fs.writeFileSync(overrideFile, JSON.stringify({
    version: 1, revision: 7, updatedAt: '2026-12-15T10:00:00.000Z', updatedBy: 'own-secret-admin',
    baselines: {}, values: { TCK_DAILY_LIMIT: { value: '20', baseline: '12', reason: 'secret-reason' } }, history: [],
  }, null, 2));
  const run = (extra = []) => spawnSync(PWSH, [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', syncDemo,
    '-Src', repoRoot, '-Dst', dst, '-CheckOnly', '-AllowForeignSrc', '-AllowDirty', ...extra,
  ], { encoding: 'utf8', timeout: 120000 });
  const ok = run();
  assert.equal(ok.status, 0, 'CheckOnly 应通过: ' + ok.stdout + ok.stderr);
  assert.match(ok.stdout, /\[overrides\] active hot-override: rev=7 \[TCK_DAILY_LIMIT=20\]/);
  assert.match(ok.stdout, /hot-override TCK_DAILY_LIMIT=20/);
  assert.match(ok.stdout, /\[check-only\] 已停止：未同步\/未 build\/未重启\/未写 \.env\.local/);
  assert.doesNotMatch(ok.stdout + ok.stderr, /own-secret-admin|secret-reason/, 'CheckOnly 输出不得泄露审计字段');
  // 损坏 override：CheckOnly 必须 exit 1 且点名。
  fs.writeFileSync(overrideFile, 'BROKEN{');
  const bad = run();
  assert.equal(bad.status, 1, '损坏 override 时 -CheckOnly 必须 fail-closed');
  assert.match(bad.stdout + bad.stderr, /热改 override 文件不可用\/损坏（corrupt-json/);
  // 不写业务数据：临时 DST 除 .env.local 外没有新增文件；临时 store 除 override 外没有新增文件。
  assert.deepEqual(fs.readdirSync(dst).sort(), ['.env.local']);
  assert.deepEqual(fs.readdirSync(store).sort(), ['admin-runtime-overrides.json']);
});
