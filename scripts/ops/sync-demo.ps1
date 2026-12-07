# Tomorrow 主仓 → demo 一键同步 + 构建 + 重启 + 验证
# 用途：把"DSH 手动映射"变成"脚本映射"——任何人跑这一个脚本，效果和我手动做的一样。
# 用法：
#   .\sync-demo.ps1                # 只同步 + 提示需要 build/重启
#   .\sync-demo.ps1 -Full         # 同步 + npm install + build + 重启 3803 + 回归
#   .\sync-demo.ps1 -Full -SkipRegression   # 不跑回归（快）
#   .\sync-demo.ps1 -Full -SkipInstall      # 确信 demo 依赖已齐时跳过 npm install
#
# 映射规则（和我之前手动做的一致）：
#   · public/**            直接复制 → 前端即时生效
#   · server/app/lib/scripts/middleware 复制 → 需要 next build + 重启
#   · .env.local 不覆盖（demo 的配置是唯一配置源）
#
# -Full 内置 npm install（2026-12-07 起）：esbuild / @tailwindcss/node 等打包依赖是
#   运行时依赖（POST /api/tomorrow/tck/generate 时 bundler 现场 require），同步不复制
#   node_modules，不在 demo 侧安装会 build 绿但生成 502（静默坑）。
#
# D-P0（2026-12-07 开关固化）：重启前用 scripts/ops/runtime-switches.ps1 的 8 键清单
#   显式注入 env（TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS/ROUTINES_TICK/
#   TASK_REAPER_TICK/TOMORROW_EXTRACT_MODEL/TCK_DAILY_LIMIT），重启后跑开关校验；
#   校验失败 = 脚本 exit 1（不再"重启完就当成功"）。见 checklist ⑥。
# 审核②（2026-12-07）内测口径：MANAGE_BYPASS=0（内部端点不暴露）；ROUTINES_TICK=1 /
#   TASK_REAPER_TICK=1 独立显式开；TCK_DAILY_LIMIT=12；GUARDIAN_TOKEN=强随机
#   （demo .env.local 未配则回退主仓 .env.local，禁止 fixture-guardian-secret）。
#   值表与核对方法：docs/plan/内测开关值-20261207.md。

param(
  [switch]$Full,
  [switch]$SkipRegression,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Continue'
$SRC = 'C:\Users\Administrator\Desktop\Today-H5-Prototype'
$DST = 'D:\chatgpt today验证路径\demo-acceptance'
$LOGDIR = 'C:\todaycap\logs'
if (-not (Test-Path $LOGDIR)) { New-Item -ItemType Directory -Force -Path $LOGDIR | Out-Null }

function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  $line | Out-File (Join-Path $LOGDIR 'sync-demo.log') -Append -Encoding utf8
  Write-Host $line
}

Say '=== 同步开始 ==='
if (-not (Test-Path $SRC)) { Say ('主仓不存在: ' + $SRC); exit 1 }
if (-not (Test-Path $DST)) { Say ('demo 不存在: ' + $DST); exit 1 }

# ---------- 运行态开关固化（D-P0）：解析唯一清单（同步/重启前就打印，失败 fail-closed）----------
$HELPER = Join-Path $PSScriptRoot 'runtime-switches.ps1'
if (-not (Test-Path $HELPER)) { $HELPER = Join-Path $SRC 'scripts\ops\runtime-switches.ps1' }
if (-not (Test-Path $HELPER)) { Say ('❌ 缺少运行态开关库 runtime-switches.ps1（开关无法固化，拒绝执行）: ' + $HELPER); exit 1 }
. $HELPER
$RT = Resolve-RuntimeSwitches -DemoEnvPath (Join-Path $DST '.env.local') -MainEnvPath (Join-Path $SRC '.env.local')
if ($RT.Missing.Count -gt 0) { Say ('❌ 运行态开关解析缺键: ' + ($RT.Missing -join ',')); exit 1 }
Say ('[runtime-switches] ' + (Format-RuntimeSwitchSummary -Resolution $RT))
foreach ($k in $RT.Switches.Keys) {
  Say ('  ' + $k.PadRight(24) + '=' + ([string]$RT.Switches[$k]).PadRight(4) + ' <- ' + $RT.Sources[$k])
}
$rtResolvedFile = Write-RuntimeSwitchResolvedFile -Resolution $RT -Path (Join-Path $LOGDIR 'runtime-switches.resolved.json')
Say ('[runtime-switches] 解析结果: ' + $rtResolvedFile + ' (fingerprint=' + $RT.Fingerprint + ')')

# 需要同步的目录（public 前端 + 后端源码）
$dirs = @('public', 'server', 'app', 'lib', 'scripts')
$copied = 0
foreach ($d in $dirs) {
  $srcDir = Join-Path $SRC $d
  $dstDir = Join-Path $DST $d
  if (-not (Test-Path $srcDir)) { continue }
  if (-not (Test-Path $dstDir)) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }
  # 递归复制（跳过 node_modules / .next / 测试数据目录）
  $files = Get-ChildItem $srcDir -Recurse -File -ErrorAction SilentlyContinue
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($srcDir.Length).TrimStart('\')
    if ($rel -match 'node_modules|\.next|\\data\\|\\backups\\') { continue }
    $target = Join-Path $dstDir $rel
    $targetDir = Split-Path $target -Parent
    if (-not (Test-Path $targetDir)) { New-Item -ItemType Directory -Force -Path $targetDir | Out-Null }
    Copy-Item $f.FullName $target -Force
    $copied++
  }
}
# 根文件（next.config.mjs 含 serverExternalPackages，漏同步会让 TCK 路由运行期炸；
# package-lock.json 供 npm install 按主仓口径装齐新增依赖）
foreach ($f in @('middleware.js', 'instrumentation.js', 'package.json', 'server-3803.js', 'next.config.mjs', 'package-lock.json')) {
  $p = Join-Path $SRC $f
  if (Test-Path $p) { Copy-Item $p (Join-Path $DST $f) -Force; $copied++ }
}
Say ('已同步 ' + $copied + ' 个文件')

if (-not $Full) {
  Say '同步完成（未 build/重启）。后端改动需跑 -Full 或手动 build+重启'
  Write-Host ''
  Write-Host '下一步：' -ForegroundColor Yellow
  Write-Host '  .\sync-demo.ps1 -Full      # 同步+npm install+build+重启+回归'
  exit 0
}

# ---- 依赖安装（-Full 且未 -SkipInstall）----
if (-not $SkipInstall) {
  Say 'npm install（主仓 package.json/lock 的新增依赖，约 1-3 分钟）...'
  $installLog = Join-Path $LOGDIR 'sync-install.log'
  Push-Location $DST
  & cmd.exe /c ('npm install --no-audit --no-fund > "' + $installLog + '" 2>&1')
  $installCode = $LASTEXITCODE
  Pop-Location
  if ($installCode -ne 0) {
    Say '❌ npm install 失败！看日志: ' + $installLog
    $errs = Select-String -Path $installLog -Pattern 'npm error|ERR!' -ErrorAction SilentlyContinue | Select-Object -First 5
    foreach ($e in $errs) { Say ('  ' + $e.Line.Trim()) }
    Say '修复后重跑本脚本（确信依赖已齐可用 -Full -SkipInstall）'
    exit 1
  }
  Say 'npm install 成功，校验打包依赖可加载 ...'
  Push-Location $DST
  foreach ($dep in @('esbuild', '@tailwindcss/node')) {
    & 'D:\node.exe' -e ("require('" + $dep + "')") *> $null
    if ($LASTEXITCODE -ne 0) {
      Say ('❌ 打包依赖不可加载: ' + $dep + '（demo node_modules 缺失；TCK 生成会 502）')
      Pop-Location
      exit 1
    }
  }
  Pop-Location
  Say '打包依赖校验通过'
} else {
  Say '已跳过 npm install（-SkipInstall）'
}

# ---- build ----
Say '开始 next build（约 75-90 秒）...'
$buildLog = Join-Path $LOGDIR 'sync-build.log'
Push-Location $DST
& cmd.exe /c ('npx next build --no-lint > "' + $buildLog + '" 2>&1')
$buildCode = $LASTEXITCODE
Pop-Location
if ($buildCode -ne 0) {
  Say '❌ build 失败！看日志: ' + $buildLog
  $errs = Select-String -Path $buildLog -Pattern 'Failed to compile|Error:|Syntax Error' -ErrorAction SilentlyContinue | Select-Object -First 5
  foreach ($e in $errs) { Say ('  ' + $e.Line.Trim()) }
  Say '修复后重跑本脚本'
  exit 1
}
Say 'build 成功'

# ---- build 完整性校验（2026-12-06 agent-85：防 .next 半成品 → 3803 ENOENT）----
# 背景：多次 kill/build 中断会留下缺 chunks / prerender-manifest 的 .next，重启后 3803 直接起不来。
# 规则：BUILD_ID 非空 + server/chunks 非空 + 关键 manifest 齐全可解析 + app/static 产物非空；
#       不完整 = exit 1，不重启、不上线（清 .next 后全量重建）。
$NODE = 'D:\node.exe'
if (-not (Test-Path $NODE)) { $NODE = 'node' }
$verifier = Join-Path $SRC 'scripts\ops\verify-build.cjs'
if (-not (Test-Path $verifier)) { Say ('❌ 缺少 build 完整性校验器（拒绝半成品上线）: ' + $verifier); exit 1 }
Say '校验 build 完整性（BUILD_ID / server-chunks / 关键 manifest）...'
& $NODE $verifier $DST
if ($LASTEXITCODE -ne 0) {
  Say '❌ build 产物不完整（见上方 [FAIL]）——不重启 3803、不发布半成品；清 .next 后重跑本脚本'
  exit 1
}
Say 'build 完整性校验通过'

# ---- 重启 3803 ----
Say '重启 3803 ...'
$nodes = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -ne $null -and $_.CommandLine.Contains('server-3803') }
foreach ($n in $nodes) {
  Stop-Process -Id $n.ProcessId -Force -ErrorAction SilentlyContinue
  Say ('  已停 PID ' + $n.ProcessId)
}
Start-Sleep -Seconds 3
# 从 demo\.env.local 读环境后启动（复用 start-all 的逻辑）
$envFile = Join-Path $DST '.env.local'
if (Test-Path $envFile) {
  foreach ($line in (Get-Content $envFile -Encoding utf8)) {
    $t = $line.Trim()
    if ($t.Length -eq 0 -or $t.StartsWith('#')) { continue }
    $eq = $t.IndexOf('=')
    if ($eq -le 0) { continue }
    [System.Environment]::SetEnvironmentVariable($t.Substring(0, $eq).Trim(), $t.Substring($eq + 1).Trim())
  }
}
# 审核②（2026-12-07）：GUARDIAN_TOKEN 只认强随机值（≥32 字符），脚本不内置任何固定样例值；
# demo .env.local 未配时回退主仓 .env.local（与 watchdog 读取口径一致），两处都无则告警（内部调度 fail-closed）。
if ([string]::IsNullOrWhiteSpace($env:GUARDIAN_TOKEN)) {
  $mainEnvFile = Join-Path $SRC '.env.local'
  if (Test-Path $mainEnvFile) {
    foreach ($line in (Get-Content $mainEnvFile -Encoding utf8)) {
      $t = $line.Trim()
      if (-not $t.StartsWith('GUARDIAN_TOKEN=')) { continue }
      $v = $t.Substring('GUARDIAN_TOKEN='.Length).Trim()
      if ($v.Length -ge 2 -and (($v[0] -eq '"' -and $v[-1] -eq '"') -or ($v[0] -eq "'" -and $v[-1] -eq "'"))) { $v = $v.Substring(1, $v.Length - 2) }
      if (-not [string]::IsNullOrWhiteSpace($v)) { [System.Environment]::SetEnvironmentVariable('GUARDIAN_TOKEN', $v.Trim()) }
      break
    }
  }
}
if ([string]::IsNullOrWhiteSpace($env:GUARDIAN_TOKEN)) {
  Say '⚠ GUARDIAN_TOKEN 未配置：内部调度（推送 tick / 凌晨夜间重建）将 fail-closed 不触发；按 docs/plan/内测开关值-20261207.md 配强随机值'
} elseif ($env:GUARDIAN_TOKEN.Length -lt 32 -or $env:GUARDIAN_TOKEN -eq 'fixture-guardian-secret') {
  Say '⚠ GUARDIAN_TOKEN 疑似弱值（长度<32 或固定样例值）：内部端点有暴露风险，按 docs/plan/内测开关值-20261207.md 换强随机值'
}
# D-P0：8 个运行态开关显式注入（0 值也写，覆盖父 shell 残留）——子进程继承，重启不再回退
$null = Set-RuntimeSwitchProcessEnv -Resolution $RT
[System.Environment]::SetEnvironmentVariable('NODE_ENV', 'production')
[System.Environment]::SetEnvironmentVariable('PORT', '3803')
[System.Environment]::SetEnvironmentVariable('TZ', 'Asia/Shanghai')
[System.Environment]::SetEnvironmentVariable('NODE_OPTIONS', '--max-old-space-size=4096')
Start-Process -FilePath 'D:\node.exe' -ArgumentList ('"' + $DST + '\server-3803.js"') -WorkingDirectory $DST -RedirectStandardOutput (Join-Path $DST 'view-out.log') -RedirectStandardError (Join-Path $DST 'view-err.log') -WindowStyle Hidden
Start-Sleep -Seconds 25

$health = 'ERR'
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3803/api/health' -UseBasicParsing -TimeoutSec 20
  $health = $r.StatusCode
} catch { }
Say ('健康检查 = ' + $health)
if ($health -ne 200) {
  Say '❌ 服务未就绪，看 ' + (Join-Path $DST 'view-err.log')
  exit 1
}

# ---- 开关校验（D-P0，重启后必须过；不过 = fail-closed）----
$rtPid = 0
try {
  $conn = Get-NetTCPConnection -LocalPort 3803 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -ne $conn) { $rtPid = [int]$conn.OwningProcess }
} catch { }
$rtVerify = Test-RuntimeSwitchesEffective -Resolution $RT -ListenPort 3803 -ServerPid $rtPid -StartupLogPath (Join-Path $DST 'view-out.log') -ReportPath (Join-Path $LOGDIR 'runtime-switches.verify.log')
if ($rtVerify.Ok) {
  Say ('✅ 运行态开关校验通过（8 键，pid=' + $rtPid + '）')
} else {
  Say ('❌ 运行态开关校验失败 ' + $rtVerify.FailCount + ' 项，见 ' + $rtVerify.ReportPath)
  Say '   → 修 .env.local 或 scripts/ops/runtime-switches.json 后重跑；不要带着错误开关继续发布'
  exit 1
}

# ---- 回归 ----
if (-not $SkipRegression) {
  $reg = 'C:\todaycap\regress-global.py'
  if (Test-Path $reg) {
    Say '跑全局回归 ...'
    $out = & 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe' $reg 2>&1
    $tail = $out | Select-Object -Last 16
    $tail | ForEach-Object { Say ('  ' + $_) }
    $passLine = $out | Where-Object { $_ -match 'PASS=.*FAIL=' } | Select-Object -Last 1
    if ($passLine -match 'FAIL=0') { Say '✅ 回归全绿' } else { Say '❌ 回归有失败，见上' }
  } else {
    Say '未找到回归脚本，跳过'
  }
}

Say '=== 完成 ==='
Write-Host ''
Write-Host '✅ 同步+build+重启+回归 完成' -ForegroundColor Green
Write-Host '  日志: C:\todaycap\logs\sync-demo.log'
