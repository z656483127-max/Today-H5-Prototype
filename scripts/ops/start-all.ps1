# Tomorrow 内测版 · 一键启动
# 用法: powershell -ExecutionPolicy Bypass -File C:\todaycap\start-all.ps1
#       powershell -ExecutionPolicy Bypass -File C:\todaycap\start-all.ps1 -CheckOnly   # 只校验运行中实例的开关，不启动
# 说明: 从 demo\.env.local 读全部配置；起 3803 / 8091 / cpolar / tick；健康检查。
# D-P0（2026-12-07）：全部运行态开关（当前 25 键：TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS/
#   ROUTINES_TICK/TASK_REAPER_TICK/TOMORROW_EXTRACT_MODEL/TCK_DAILY_LIMIT/TOMORROW_AGENT_TASKS/
#   TOMORROW_PROACTIVE_SHADOW/TOMORROW_VERIFIER/TOMORROW_RELATION_EXTRACT/TCK_SOURCE_*/PUSH_JUDGE_DRYRUN/
#   LABEL_PRODUCER_ENABLED/CARD_SCHEMA_V2/FEED_BATCHES/REAL_MODEL_ENABLED/TOMORROW_AUTHN_*/
#   TOMORROW_ASR_ENABLED/TOMORROW_TTS_ENABLED）由
#   scripts/ops/runtime-switches.ps1 统一清单显式注入 + 启动后校验，不再依赖父 shell env。
#   任一重启路径（本脚本 / sync-demo / watchdog）都必须走同一清单，见 checklist ⑥。
# 审核②（2026-12-07）内测口径：MANAGE_BYPASS=0（内部端点不暴露）；例程/租约用独立开关
#   ROUTINES_TICK=1 / TASK_REAPER_TICK=1 显式开（不靠 MANAGE_BYPASS=1 联动）；
#   TCK_DAILY_LIMIT=12；GUARDIAN_TOKEN=强随机（≥32 字符，禁止 fixture-guardian-secret）。
#   值表与核对方法：docs/plan/内测开关值-20261207.md。

param(
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Continue'
$DEMO = 'D:\chatgpt today验证路径\demo-acceptance'
$REPO = 'C:\Users\Administrator\Desktop\Today-H5-Prototype'
$NODE = 'D:\node.exe'
$LOGDIR = 'C:\todaycap\logs'
if (-not (Test-Path $LOGDIR)) { New-Item -ItemType Directory -Force -Path $LOGDIR | Out-Null }

function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  $line | Out-File (Join-Path $LOGDIR 'start-all.log') -Append -Encoding utf8
  Write-Host $line
}

function PortOpen($port) {
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $c.Connect('127.0.0.1', $port)
    return $true
  } catch {
    return $false
  } finally {
    try { $c.Close() } catch {}
  }
}

# ---------- 0. 运行态开关固化（D-P0）----------
# 唯一清单：scripts/ops/runtime-switches.ps1。值优先级：demo .env.local > 主仓 .env.local > 固化默认。
$HELPER = Join-Path $PSScriptRoot 'runtime-switches.ps1'
if (-not (Test-Path $HELPER)) { $HELPER = Join-Path $REPO 'scripts\ops\runtime-switches.ps1' }
if (-not (Test-Path $HELPER)) { Say ('❌ 缺少运行态开关库 runtime-switches.ps1（开关无法固化，拒绝启动）: ' + $HELPER); exit 1 }
. $HELPER
$RT = Resolve-RuntimeSwitches -DemoEnvPath (Join-Path $DEMO '.env.local') -MainEnvPath (Join-Path $REPO '.env.local')
if ($RT.Missing.Count -gt 0) { Say ('❌ 运行态开关解析缺键: ' + ($RT.Missing -join ',')); exit 1 }
Say ('[runtime-switches] ' + (Format-RuntimeSwitchSummary -Resolution $RT))
foreach ($k in $RT.Switches.Keys) {
  Say ('  ' + $k.PadRight(24) + '=' + ([string]$RT.Switches[$k]).PadRight(4) + ' <- ' + $RT.Sources[$k])
}
$rtResolvedFile = Write-RuntimeSwitchResolvedFile -Resolution $RT -Path (Join-Path $LOGDIR 'runtime-switches.resolved.json')
Say ('[runtime-switches] 解析结果: ' + $rtResolvedFile + ' (fingerprint=' + $RT.Fingerprint + ')')

# ---------- 0b. 内部端点令牌（审核②2026-12-07）----------
# GUARDIAN_TOKEN 只认强随机值（≥32 字符；禁止 fixture-guardian-secret 这类样例值）。
# 来源优先级：部署 demo .env.local > 主仓 .env.local > 继承进程 env（继承值可能来自旧父 shell，仅作降级）。
# 两处文件都没有 = 不注入：server.js 的推送 tick / 凌晨夜间重建 fail-closed 不触发，脚本给出告警。
function Read-FileGuardianToken([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path $Path)) { return '' }
  try {
    foreach ($line in (Get-Content $Path -Encoding utf8)) {
      $t = $line.Trim()
      if (-not $t.StartsWith('GUARDIAN_TOKEN=')) { continue }
      $v = $t.Substring('GUARDIAN_TOKEN='.Length).Trim()
      if ($v.Length -ge 2 -and (($v[0] -eq '"' -and $v[-1] -eq '"') -or ($v[0] -eq "'" -and $v[-1] -eq "'"))) { $v = $v.Substring(1, $v.Length - 2) }
      return $v.Trim()
    }
  } catch { }
  return ''
}
$guardianToken = Read-FileGuardianToken (Join-Path $DEMO '.env.local')
$guardianSource = 'demo-env.local'
if ([string]::IsNullOrWhiteSpace($guardianToken)) {
  $guardianToken = Read-FileGuardianToken (Join-Path $REPO '.env.local')
  $guardianSource = 'main-env.local'
}
if ([string]::IsNullOrWhiteSpace($guardianToken)) {
  $guardianToken = [string]$env:GUARDIAN_TOKEN
  $guardianSource = 'inherited-process-env'
}
if ([string]::IsNullOrWhiteSpace($guardianToken)) {
  Say '⚠ GUARDIAN_TOKEN 未配置：内部调度（推送 tick / 凌晨夜间重建）将 fail-closed 不触发；按 docs/plan/内测开关值-20261207.md 配强随机值'
} else {
  if ($guardianToken.Length -lt 32 -or $guardianToken -eq 'fixture-guardian-secret') {
    Say ('⚠ GUARDIAN_TOKEN 疑似弱值（长度=' + $guardianToken.Length + '，来源=' + $guardianSource + '）：内部端点有暴露风险，按 docs/plan/内测开关值-20261207.md 换 ≥32 字符强随机值')
  }
  [System.Environment]::SetEnvironmentVariable('GUARDIAN_TOKEN', $guardianToken)
  Say ('[guardian-token] 已注入（长度=' + $guardianToken.Length + '，来源=' + $guardianSource + '；值不落日志）')
}

# ---------- 0c. 公网入口展示（2026-12-10 稳定性线）----------
# 旧版把 cpolar 子域硬编码在启动横幅里（31529052.r3.cpolar.cn），隧道换域后横幅与实际入口长期不一致，
# 误导排障。这里统一从部署配置读取：demo .env.local > 主仓 .env.local > 继承 env；都没有则明确写未配置。
function Read-FileEnvValue([string]$Path, [string]$Name) {
  if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path $Path)) { return '' }
  try {
    foreach ($line in (Get-Content $Path -Encoding utf8)) {
      $t = $line.Trim()
      if (-not $t.StartsWith($Name + '=')) { continue }
      $v = $t.Substring($Name.Length + 1).Trim()
      if ($v.Length -ge 2 -and (($v[0] -eq '"' -and $v[-1] -eq '"') -or ($v[0] -eq "'" -and $v[-1] -eq "'"))) { $v = $v.Substring(1, $v.Length - 2) }
      return $v.Trim()
    }
  } catch { }
  return ''
}
function Resolve-PublicOrigin {
  foreach ($name in @('TOMORROW_PUBLIC_ORIGIN', 'TOMORROW_AUTHN_ORIGIN')) {
    foreach ($path in @((Join-Path $DEMO '.env.local'), (Join-Path $REPO '.env.local'))) {
      $v = Read-FileEnvValue $path $name
      if (-not [string]::IsNullOrWhiteSpace($v) -and $v -ne 'auto' -and $v -match '^https?://') { return $v }
    }
    $inherited = [string][Environment]::GetEnvironmentVariable($name)
    if (-not [string]::IsNullOrWhiteSpace($inherited) -and $inherited -ne 'auto' -and $inherited -match '^https?://') { return $inherited }
  }
  return '（未配置 TOMORROW_PUBLIC_ORIGIN；以隧道实际域名为准）'
}

if ($CheckOnly) {
  $rtPid = 0
  try {
    $conn = Get-NetTCPConnection -LocalPort 3803 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $conn) { $rtPid = [int]$conn.OwningProcess }
  } catch { }
  $rtLog = Get-LatestServerOutLog -PreferPath (Join-Path $DEMO 'view-out.log')
  $rtVerify = Test-RuntimeSwitchesEffective -Resolution $RT -ListenPort 3803 -ServerPid $rtPid -StartupLogPath $rtLog -ReportPath (Join-Path $LOGDIR 'runtime-switches.verify.log')
  if ($rtVerify.Ok) { Say '✅ 运行态开关校验通过（全部键）'; exit 0 }
  Say ('❌ 运行态开关校验失败 ' + $rtVerify.FailCount + ' 项，见 ' + $rtVerify.ReportPath)
  exit 1
}

# ---------- 1. 主服务 3803 ----------
if (PortOpen 3803) {
  Say '3803 已在监听，跳过'
} else {
  Say '启动主服务 3803'
  # 隐私 P0②（2026-12-07）：重启前做 WAL checkpoint。此时 3803 未监听 = 没有并发连接，
  # 是最安全的时点；TRUNCATE 会把 app.sqlite-wal 收敛到 0，避免"已删除内容仍留在 4MB WAL"。
  # 失败不阻塞启动（只告警）；日常定时降级由 backup.ps1 的 checkpoint 负责。
  $ckptScript = Join-Path $PSScriptRoot 'sqlite-checkpoint.mjs'
  if (-not (Test-Path $ckptScript)) { $ckptScript = Join-Path $REPO 'scripts\ops\sqlite-checkpoint.mjs' }
  if (Test-Path $ckptScript) {
    try {
      $ckptOut = (& $NODE '--disable-warning=ExperimentalWarning' $ckptScript 'checkpoint' '--mode' 'truncate' '--data-dir' 'C:\todaycap\view-data' '--authn-dir' 'C:\todaycap\view-authn' '--json' 2>$null | Out-String).Trim()
      if ($ckptOut.Length -gt 0) {
        $ckptJson = $ckptOut | ConvertFrom-Json
        $walParts = @($ckptJson.databases | ForEach-Object {
          if ($_.skipped) { (Split-Path $_.db -Leaf) + ' skipped=' + $_.skipped }
          elseif ($_.error) { (Split-Path $_.db -Leaf) + ' ERROR=' + $_.error }
          else { (Split-Path $_.db -Leaf) + ' wal=' + $_.walBytesBefore + 'B->' + $_.walBytesAfter + 'B busy=' + $_.busy }
        })
        Say ('[wal] 重启前 checkpoint: ' + ($walParts -join '; '))
      } else {
        Say '⚠ [wal] checkpoint 无输出（继续启动）'
      }
    } catch {
      Say ('⚠ [wal] checkpoint 失败（继续启动）: ' + $_.Exception.Message)
    }
  } else {
    Say '⚠ 未找到 sqlite-checkpoint.mjs，跳过重启前 WAL checkpoint'
  }
  $envFile = Join-Path $DEMO '.env.local'
  if (Test-Path $envFile) {
    $lines = Get-Content $envFile -Encoding utf8
    foreach ($line in $lines) {
      $t = $line.Trim()
      if ($t.Length -eq 0) { continue }
      if ($t.StartsWith('#')) { continue }
      $eq = $t.IndexOf('=')
      if ($eq -le 0) { continue }
      $k = $t.Substring(0, $eq).Trim()
      $v = $t.Substring($eq + 1).Trim()
      if ($k.Length -gt 0) {
        [System.Environment]::SetEnvironmentVariable($k, $v)
      }
    }
  }
  # D-P0：全部运行态开关显式注入（0 值也写，覆盖父 shell 残留）——子进程继承，任何重启都带
  $null = Set-RuntimeSwitchProcessEnv -Resolution $RT
  [System.Environment]::SetEnvironmentVariable('NODE_ENV', 'production')
  [System.Environment]::SetEnvironmentVariable('PORT', '3803')
  [System.Environment]::SetEnvironmentVariable('TZ', 'Asia/Shanghai')
  [System.Environment]::SetEnvironmentVariable('NODE_OPTIONS', '--max-old-space-size=4096')
  Start-Process -FilePath $NODE -ArgumentList ('"' + $DEMO + '\server-3803.js"') -WorkingDirectory $DEMO -RedirectStandardOutput (Join-Path $DEMO 'view-out.log') -RedirectStandardError (Join-Path $DEMO 'view-err.log') -WindowStyle Hidden
  Start-Sleep -Seconds 22
  if (PortOpen 3803) { Say '3803 启动成功' } else { Say '3803 启动失败，看 view-err.log' }
}

# ---------- 2. 语音桥 8091 ----------
$VOICE = 'D:\chatgpt today验证路径\voice-bridge'
if (Test-Path (Join-Path $VOICE 'server.mjs')) {
  if (PortOpen 8091) {
    Say '8091 已在监听，跳过'
  } else {
    Say '启动语音桥 8091'
    $vEnv = Join-Path $VOICE '.env'
    if (Test-Path $vEnv) {
      foreach ($line in (Get-Content $vEnv -Encoding utf8)) {
        $t = $line.Trim()
        if ($t.Length -eq 0 -or $t.StartsWith('#')) { continue }
        $eq = $t.IndexOf('=')
        if ($eq -le 0) { continue }
        [System.Environment]::SetEnvironmentVariable($t.Substring(0, $eq).Trim(), $t.Substring($eq + 1).Trim())
      }
    }
    Start-Process -FilePath $NODE -ArgumentList ('"' + $VOICE + '\server.mjs"') -WorkingDirectory $VOICE -RedirectStandardOutput (Join-Path $VOICE 'out.log') -RedirectStandardError (Join-Path $VOICE 'err.log') -WindowStyle Hidden
    Start-Sleep -Seconds 6
    if (PortOpen 8091) { Say '8091 启动成功' } else { Say '8091 未监听（语音降级 HTTP 兜底）' }
  }
} else {
  Say '未找到 voice-bridge，跳过'
}

# ---------- 3. cpolar ----------
$cpolarExe = 'C:\Program Files\cpolar\cpolar.exe'
if (Test-Path $cpolarExe) {
  $cp = Get-Process cpolar -ErrorAction SilentlyContinue
  if ($cp) {
    Say 'cpolar 已运行'
  } else {
    Say '启动 cpolar 隧道'
    Start-Process -FilePath $cpolarExe -ArgumentList 'start', 'default' -WindowStyle Hidden
    Start-Sleep -Seconds 8
    Say 'cpolar 启动（公网地址看 dashboard.cpolar.com/status）'
  }
} else {
  Say '未找到 cpolar，公网不可用（LAN 仍可用）'
}

# ---------- 4. tick 定时器 ----------
$tickPs = 'C:\todaycap\routines-tick.ps1'
if (Test-Path $tickPs) {
  $running = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -ne $null -and $_.CommandLine.Contains('routines-tick') }
  if ($running) {
    Say 'tick 定时器已运行'
  } else {
    Say '启动 tick 定时器'
    Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $tickPs -WindowStyle Hidden
  }
}

# ---------- 5. 健康检查 ----------
Start-Sleep -Seconds 2
$code = 'unknown'
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3803/api/health' -UseBasicParsing -TimeoutSec 15
  $code = $r.StatusCode
} catch {
  $code = 'ERR'
}
Say ('健康检查 /api/health = ' + $code)

# ---------- 6. 运行态开关启动后校验（D-P0）----------
$rtPid = 0
try {
  $conn = Get-NetTCPConnection -LocalPort 3803 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -ne $conn) { $rtPid = [int]$conn.OwningProcess }
} catch { }
$rtLog = Get-LatestServerOutLog -PreferPath (Join-Path $DEMO 'view-out.log')
$rtVerify = Test-RuntimeSwitchesEffective -Resolution $RT -ListenPort 3803 -ServerPid $rtPid -StartupLogPath $rtLog -ReportPath (Join-Path $LOGDIR 'runtime-switches.verify.log')
if ($rtVerify.Ok) {
  Say ('✅ 运行态开关校验通过（全部键，pid=' + $rtPid + '）')
} else {
  Say ('❌ 运行态开关校验失败 ' + $rtVerify.FailCount + ' 项，见 ' + $rtVerify.ReportPath)
}

Write-Host ''
Write-Host '=== 启动完成 ===' -ForegroundColor Green
Write-Host '  本地:  http://127.0.0.1:3803'
Write-Host '  LAN:   https://192.168.18.4:8443'
Write-Host ('  公网:  ' + (Resolve-PublicOrigin))
Write-Host '  日志:  C:\todaycap\logs\start-all.log'
Write-Host '  账号:  beta01~beta05 / <已轮换，见密码管理器> ; admin / <已轮换，见密码管理器>'

if (-not $rtVerify.Ok) { exit 1 }
