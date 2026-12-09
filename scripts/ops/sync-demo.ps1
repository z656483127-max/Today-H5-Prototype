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
<<<<<<< HEAD
# D-P0（2026-12-07 开关固化）：重启前用 scripts/ops/runtime-switches.ps1 的唯一开关清单（25 键）
=======
# D-P0（2026-12-07 开关固化）：重启前用 scripts/ops/runtime-switches.ps1 的唯一开关清单（19 键）
>>>>>>> feat/batch2-capability
#   显式注入 env（TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS/ROUTINES_TICK/
#   TASK_REAPER_TICK/TOMORROW_EXTRACT_MODEL/TCK_DAILY_LIMIT/TOMORROW_AGENT_TASKS），重启后跑开关校验；
#   校验失败 = 脚本 exit 1（不再"重启完就当成功"）。见 checklist ⑥。
# 审核②（2026-12-07）内测口径：MANAGE_BYPASS=0（内部端点不暴露）；ROUTINES_TICK=1 /
#   TASK_REAPER_TICK=1 独立显式开；TCK_DAILY_LIMIT=12；GUARDIAN_TOKEN=强随机
#   （demo .env.local 未配则回退主仓 .env.local，禁止 fixture-guardian-secret）。
#   值表与核对方法：docs/plan/内测开关值-20261207.md。
#
# 部署留痕 + 中文路径（2026-12-07 修复）：
#   ① BUILD_SHA：脚本用 `git rev-parse --short HEAD` 解析主仓 commit，解析失败 fail-closed；
#      -Full 部署时写入 demo `.env.local` 的 TOMORROW_BUILD_SHA + 重启进程 env，
#      重启后校验 3803 启动日志 `[tomorrow-release]` 的 version == 本次 SHA（不匹配 exit 1），
#      并把 commit/同步统计/开关指纹写入 C:\todaycap\logs\deploy-manifest.json（历史 jsonl）。
#      修复前：demo 非 git 仓、banner 恒 `version:"unknown"`，线上问题无法定位到提交。
#   ② docs/evals：改走 scripts/ops/demo-sync.cjs（`git -c core.quotepath=false ls-files -z`）。
#      修复前手工部署直接消费默认 `git ls-files`（非 ASCII 路径被输出成 "\345\..." 八进制
#      转义串 → 拼路径必失败），52 个中文/带圈号文件名的 docs/evals 从不进 demo。
#      同步后逐文件哈希复核，缺失/不一致 exit 1。

param(
  [switch]$Full,
  [switch]$SkipRegression,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Continue'
$SRC = 'C:\Users\Administrator\Desktop\Today-H5-Prototype'
$DST = 'D:\chatgpt today验证路径\demo-acceptance'
$LOGDIR = 'C:\todaycap\logs'
$NODE = 'D:\node.exe'
if (-not (Test-Path $NODE)) { $NODE = 'node' }
if (-not (Test-Path $LOGDIR)) { New-Item -ItemType Directory -Force -Path $LOGDIR | Out-Null }

function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  $line | Out-File (Join-Path $LOGDIR 'sync-demo.log') -Append -Encoding utf8
  Write-Host $line
}

# 从命令输出里取最后一行 JSON（demo-sync.cjs / 其它 CLI 的 ASCII JSON 契约；PS5.1/7 都可用）
function Get-LastJsonLine($Lines) {
  $text = ($Lines | Out-String)
  $hits = [regex]::Matches($text, '(?m)^\s*\{.*\}\s*$')
  if ($hits.Count -eq 0) { return $null }
  return $hits[$hits.Count - 1].Value.Trim()
}

# 幂等写 demo .env.local 的 TOMORROW_BUILD_SHA（保留其余行/换行风格；值未变不写盘；重复键去重）
function Set-DemoBuildSha([string]$Path, [string]$Sha) {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
  $line = 'TOMORROW_BUILD_SHA=' + $Sha
  $keyPattern = '^[ \t]*TOMORROW_BUILD_SHA[ \t]*='
  # 按“行 + 换行符”切分（捕获组保留分隔符），重建时原样拼接，不改其它行/换行风格
  $parts = [regex]::Split($text, '(\r\n|\n|\r)')
  $found = $false
  $changed = $false
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($part in $parts) {
    if ($part -match $keyPattern) {
      if ($found) { $changed = $true; continue }
      $found = $true
      if ($part.Trim() -eq $line) { $out.Add($part) } else { $out.Add($line); $changed = $true }
      continue
    }
    $out.Add($part)
  }
  if (-not $found) {
    $nl = "`n"
    if ($text.Contains("`r`n")) { $nl = "`r`n" }
    $out.Add($line + $nl)
    $changed = $true
  }
  if (-not $changed) { return 'unchanged' }
  $tmp = $Path + '.tmp-buildsha'
  [System.IO.File]::WriteAllText($tmp, [string]::Join('', $out), $utf8)
  Move-Item -LiteralPath $tmp -Destination $Path -Force
  if ($found) { return 'updated' }
  return 'added'
}

Say '=== 同步开始 ==='
if (-not (Test-Path $SRC)) { Say ('主仓不存在: ' + $SRC); exit 1 }
if (-not (Test-Path $DST)) { Say ('demo 不存在: ' + $DST); exit 1 }

# ---------- 发布留痕①：解析主仓 commit SHA（部署必须知道"发的是哪个 commit"；取不到 = fail-closed）----------
# 背景（full-audit D-9 / 部署留痕）：demo-acceptance 不是 git 仓、靠目录复制部署，
# 旧脚本不设 TOMORROW_BUILD_SHA → app/api/health/release.cjs 的 git fallback 失败 →
# 线上 banner 恒 version:"unknown"，出问题无法回答"线上是哪个 commit"。
$BUILD_SHA_FULL = ''
$BUILD_SHA = ''
$BUILD_SHA_DIRTY = $false
try {
  $BUILD_SHA_FULL = (& git -C $SRC rev-parse HEAD 2>$null | Out-String).Trim()
  $BUILD_SHA = (& git -C $SRC rev-parse --short HEAD 2>$null | Out-String).Trim()
  $dirtyOut = (& git -C $SRC status --porcelain 2>$null | Out-String).Trim()
  $BUILD_SHA_DIRTY = ($dirtyOut.Length -gt 0)
} catch { }
if ($BUILD_SHA -notmatch '^[0-9a-f]{7,40}$') {
  Say ('❌ 无法解析主仓 BUILD_SHA（git rev-parse --short HEAD）: SRC=' + $SRC + ' 值="' + $BUILD_SHA + '"')
  Say '   TOMORROW_BUILD_SHA 不允许是 unknown：部署必须可追溯（确认 SRC 是 git 仓库且 git 可用后重跑）'
  exit 1
}
if ($BUILD_SHA_FULL -notmatch '^[0-9a-f]{7,40}$') { $BUILD_SHA_FULL = $BUILD_SHA }
Say ('[build-sha] short=' + $BUILD_SHA + ' full=' + $BUILD_SHA_FULL + ' dirty=' + $BUILD_SHA_DIRTY + ' source=git rev-parse')
if ($BUILD_SHA_DIRTY) {
  Say '⚠ 主仓工作区存在未提交改动：部署留痕只能追到 commit，未提交内容不在留痕内（部署前应提交）'
}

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

# ---------- docs/evals 同步（tracked 清单；中文/带圈号文件名安全）----------
# 只同步 git 跟踪的文件（不复制未跟踪垃圾）；路径解析走 demo-sync.cjs：
#   git -c core.quotepath=false ls-files -z → NUL 切分 → 原始 UTF-8 路径。
# 旧手工部署直接消费默认 git ls-files 输出，非 ASCII 路径是 "\345\..." 转义串，
# 拼磁盘路径必失败 → 52 个中文/带圈号文件名 docs/evals 从不进 demo（2026-12-07 实测）。
$syncHelper = Join-Path $SRC 'scripts\ops\demo-sync.cjs'
if (-not (Test-Path $syncHelper)) { Say ('❌ 缺少 docs/evals 同步器（中文路径安全）: ' + $syncHelper); exit 1 }
Say '同步 docs/evals（tracked 清单，含中文/带圈号文件名）...'
$syncOut = & $NODE $syncHelper copy --root $SRC --dest $DST --dirs docs,evals 2>&1
$syncCode = $LASTEXITCODE
$syncLine = Get-LastJsonLine $syncOut
if ($syncCode -ne 0 -or [string]::IsNullOrWhiteSpace($syncLine)) {
  foreach ($l in $syncOut) { Say ('  ' + $l) }
  Say '❌ docs/evals 同步失败（fail-closed）；修复后重跑本脚本'
  exit 1
}
$syncSummary = $syncLine | ConvertFrom-Json
Say ('[docs/evals] tracked=' + $syncSummary.total + ' copied=' + $syncSummary.copied + ' unchanged=' + $syncSummary.unchanged + ' nonAscii=' + $syncSummary.nonAscii + ' verified=' + $syncSummary.verified)
if (-not $syncSummary.ok) {
  Say ('❌ docs/evals 同步后复核失败：missing=' + $syncSummary.missing.Count + ' mismatched=' + $syncSummary.mismatched.Count)
  foreach ($m in $syncSummary.missing) { Say ('  missing: ' + $m) }
  foreach ($m in $syncSummary.mismatched) { Say ('  mismatched: ' + $m) }
  exit 1
}

if (-not $Full) {
  Say ('同步完成（未 build/重启）。BUILD_SHA=' + $BUILD_SHA + '（-Full 部署时写入 demo .env.local 并校验 banner）；后端改动需跑 -Full 或手动 build+重启')
  Write-Host ''
  Write-Host '下一步：' -ForegroundColor Yellow
  Write-Host '  .\sync-demo.ps1 -Full      # 同步+npm install+build+重启+回归+发布留痕校验'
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
$verifier = Join-Path $SRC 'scripts\ops\verify-build.cjs'
if (-not (Test-Path $verifier)) { Say ('❌ 缺少 build 完整性校验器（拒绝半成品上线）: ' + $verifier); exit 1 }
Say '校验 build 完整性（BUILD_ID / server-chunks / 关键 manifest）...'
& $NODE $verifier $DST
if ($LASTEXITCODE -ne 0) {
  Say '❌ build 产物不完整（见上方 [FAIL]）——不重启 3803、不发布半成品；清 .next 后重跑本脚本'
  exit 1
}
Say 'build 完整性校验通过'

# ---- 发布留痕②：把本次构建 commit 写进 demo 部署配置 + 进程 env（重启后 banner 不再 unknown）----
# demo/.env.local 是 3803 的唯一配置源：server-3803.js 启动时 @next/env 加载它、watchdog/start-all
# 重启也按 demo .env.local 解析 → 写这一行后任何重启路径的 [tomorrow-release] 都能追到 commit。
$envFile = Join-Path $DST '.env.local'
if (-not (Test-Path $envFile)) { Say ('❌ demo 缺少 .env.local（部署配置源）: ' + $envFile); exit 1 }
$shaState = Set-DemoBuildSha -Path $envFile -Sha $BUILD_SHA
[System.Environment]::SetEnvironmentVariable('TOMORROW_BUILD_SHA', $BUILD_SHA)
Say ('[build-sha] demo .env.local: TOMORROW_BUILD_SHA=' + $BUILD_SHA + '（' + $shaState + '）')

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
# D-P0：全部运行态开关显式注入（0 值也写，覆盖父 shell 残留）——子进程继承，重启不再回退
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
  Say ('✅ 运行态开关校验通过（全部键，pid=' + $rtPid + '）')
} else {
  Say ('❌ 运行态开关校验失败 ' + $rtVerify.FailCount + ' 项，见 ' + $rtVerify.ReportPath)
  Say '   → 修 .env.local 或 scripts/ops/runtime-switches.json 后重跑；不要带着错误开关继续发布'
  exit 1
}

# ---- 发布留痕③：重启后校验线上 banner 版本 == 本次构建 SHA（不匹配 = 不回绿）----
Say '校验发布留痕（3803 启动日志 [tomorrow-release] version）...'
$releaseLog = Join-Path $DST 'view-out.log'
$releaseOut = & $NODE $syncHelper release --log $releaseLog --expect $BUILD_SHA 2>&1
$releaseCode = $LASTEXITCODE
$releaseLine = Get-LastJsonLine $releaseOut
if ($releaseCode -ne 0 -or [string]::IsNullOrWhiteSpace($releaseLine)) {
  foreach ($l in $releaseOut) { Say ('  ' + $l) }
  Say ('❌ 发布留痕校验失败：' + $releaseLog + ' 未出现 version=' + $BUILD_SHA + ' 的 [tomorrow-release] banner（见上）')
  exit 1
}
$release = $releaseLine | ConvertFrom-Json
if ($release.version -ne $BUILD_SHA) {
  Say ('❌ 发布留痕校验失败：banner version=' + $release.version + ' != 本次构建 ' + $BUILD_SHA)
  exit 1
}
Say ('✅ 发布留痕校验通过：[tomorrow-release] version=' + $release.version + ' == 本次构建 ' + $BUILD_SHA)

# ---- 部署清单（留痕）：最近一次 deploy-manifest.json + 历史 deploy-manifests.jsonl ----
$manifest = [ordered]@{
  object = 'tomorrow-deploy-manifest'
  deployedAt = (Get-Date).ToString('o')
  host = $env:COMPUTERNAME
  source = [ordered]@{
    root = $SRC
    head = $BUILD_SHA_FULL
    shortSha = $BUILD_SHA
    dirty = $BUILD_SHA_DIRTY
  }
  release = [ordered]@{
    log = $releaseLog
    version = $release.version
    verified = ($release.version -eq $BUILD_SHA)
  }
  sync = [ordered]@{
    copiedFiles = $copied
    docsEvals = [ordered]@{
      total = $syncSummary.total
      copied = $syncSummary.copied
      unchanged = $syncSummary.unchanged
      nonAscii = $syncSummary.nonAscii
      verified = $syncSummary.verified
    }
  }
  runtimeSwitches = [ordered]@{
    fingerprint = $RT.Fingerprint
    resolvedPath = $rtResolvedFile
  }
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$manifestPath = Join-Path $LOGDIR 'deploy-manifest.json'
[System.IO.File]::WriteAllText($manifestPath, (($manifest | ConvertTo-Json -Depth 8) + [Environment]::NewLine), $utf8NoBom)
$historyPath = Join-Path $LOGDIR 'deploy-manifests.jsonl'
[System.IO.File]::AppendAllText($historyPath, (($manifest | ConvertTo-Json -Compress -Depth 8) + [Environment]::NewLine), $utf8NoBom)
Say ('[deploy-manifest] ' + $manifestPath + '（历史追加: ' + $historyPath + '）')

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
Write-Host '✅ 同步+build+重启+回归+发布留痕校验 完成' -ForegroundColor Green
Write-Host ('   BUILD_SHA: ' + $BUILD_SHA + '（demo .env.local + banner 已对齐；清单: C:\todaycap\logs\deploy-manifest.json）')
Write-Host '  日志: C:\todaycap\logs\sync-demo.log'
