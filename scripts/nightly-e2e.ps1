# =============================================================================
# Tomorrow 每晚真机回归（DSH T4 / cc 第 2 周）
#
# 每晚定时跑两条真机脚本（真模型 + 真浏览器），结果写
#   C:\todaycap\nightly-reports\<yyyy-MM-dd>.log（业务日 = Asia/Shanghai）
# 失败在控制台标红、日志里带 [FAIL]；退出码 0=全过 / 1=有用例失败 / 2=环境阻塞。
#
# 跑的两条脚本（都在仓 scripts/ 下，手动跑法见各自文件头注释）：
#   scripts\keypath-e2e.cjs    关键路径 P1-P5（开页/聊天/记忆/跨会话/任务草案）
#   scripts\everyday-e2e.cjs   19 句日常说法分流回归
#
# 依赖（缺一即阻塞，脚本会先说清楚再退出）：
#   1) 真模型：读仓 .env.local 的 DEEPSEEK_API_KEY / REAL_MODEL_ENABLED（值不打印）
#   2) Playwright：仓内 package.json 与 node_modules 目前都没有（=「需装」）。
#      本脚本按顺序找：仓内 require.resolve → -PlaywrightNodePath 参数 → 环境变量
#      NIGHTLY_PLAYWRIGHT_NODE_PATH → NODE_PATH → 本机已知副本 D:\todaycap\pw-mcp\node_modules。
#      借到外部副本时日志会写明「仓内缺，需装；本次借用 …」；都找不到 → 阻塞退出。
#   3) 起一个独立实例（默认端口 3530）：node scripts\start-demo.cjs，
#      env 强制 REAL_MODEL_ENABLED=1 / TOMORROW_DEMO_SESSION=1 / TOMORROW_AUTHN_ENABLED=0 /
#      TCK_CARD=1 / SCHEDULER_ENABLED=0，数据目录隔离到 C:\todaycap\nightly-data\<run>\data，
#      不写仓 data/。若端口上已有可用实例则复用（不关别人的）。
#
# 用法（本机已验证）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\nightly-e2e.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\nightly-e2e.ps1 -SkipEveryday
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\nightly-e2e.ps1 -BaseUrl http://127.0.0.1:3803
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\nightly-e2e.ps1 -RegisterTask     # 每天 23:00（Asia/Shanghai）
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\nightly-e2e.ps1 -UnregisterTask
#
# 计划任务：名 Tomorrow-NightlyE2E，触发器每天 23:00 业务时区（默认 Asia/Shanghai），
#   注册时按本机时区换算并打印映射；与 Tomorrow-Backup / Tomorrow-StartAll 同口径
#   （当前用户、仅登录时运行）。-TaskTimeZone Local 可改成按本机时区。
#
# 注意：
#   · Next 15 不支持从环境变量改 distDir（start-demo.cjs 的 TOMORROW_DIST_DIR 在 Next 15 下
#     实测被忽略），所以本脚本用仓默认 .next。启动前会检查「同仓已有 dev/start-demo 进程」
#     与端口占用，撞上就阻塞，避免互相踩 .next 缓存。
#   · 日志按业务日追加，同一晚手动重跑不会覆盖。
# =============================================================================
[CmdletBinding()]
param(
  [int]$Port = 3530,
  [string]$BaseUrl = '',
  [string]$LogDir = 'C:\todaycap\nightly-reports',
  [string]$DataDir = 'C:\todaycap\nightly-data',
  [string]$PlaywrightNodePath = '',
  [int]$ServerStartTimeoutSec = 240,
  [int]$KeypathTimeoutSec = 900,
  [int]$EverydayTimeoutSec = 1800,
  [switch]$KeepServer,
  [switch]$SkipKeypath,
  [switch]$SkipEveryday,
  [switch]$RegisterTask,
  [string]$TaskTime = '23:00',
  [string]$TaskTimeZone = 'Asia/Shanghai',
  [switch]$UnregisterTask
)

$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
$scriptFullPath = $MyInvocation.MyCommand.Path
$script:logFile = ''
$script:blocked = $false
$script:failed = $false
$script:serverProc = $null
$script:startedServer = $false
$script:runStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$script:lockFile = ''

# ---------- 业务时区 / 时间工具 ----------
function Get-BusinessTz {
  foreach ($id in @('China Standard Time', 'Asia/Shanghai')) {
    try { return [TimeZoneInfo]::FindSystemTimeZoneById($id) } catch { }
  }
  return $null
}
function Get-BusinessNow {
  $tz = Get-BusinessTz
  if ($null -eq $tz) { return (Get-Date) }
  return [TimeZoneInfo]::ConvertTime([DateTime]::UtcNow, $tz)
}
function Get-LocalTzName {
  try { return ([TimeZoneInfo]::Local).Id } catch { return 'unknown' }
}

# ---------- 日志 ----------
function Initialize-NightlyLog {
  if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }
  $bizDate = (Get-BusinessNow).ToString('yyyy-MM-dd')
  $script:logFile = Join-Path $LogDir ($bizDate + '.log')
  $bizNow = (Get-BusinessNow).ToString('yyyy-MM-dd HH:mm:ss')
  $head = @(
    '',
    '===========================================================================',
    ('[RUN ] 夜间真机回归 开始  run=' + $script:runStamp),
    ('        业务日(Asia/Shanghai)=' + $bizNow + '  本机时区=' + (Get-LocalTzName) + '  本机时间=' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')),
    ('        仓=' + $repo),
    '==========================================================================='
  )
  foreach ($h in $head) { Add-Content -Path $script:logFile -Value $h -Encoding UTF8; Write-Host $h }
}
function Write-Log {
  param([string]$Message, [ValidateSet('INFO', 'OK', 'WARN', 'FAIL')][string]$Level = 'INFO')
  $line = '[' + (Get-Date -Format 'HH:mm:ss') + '][' + $Level + '] ' + $Message
  if ($script:logFile) { Add-Content -Path $script:logFile -Value $line -Encoding UTF8 }
  switch ($Level) {
    'FAIL' { Write-Host $line -ForegroundColor Red }
    'WARN' { Write-Host $line -ForegroundColor Yellow }
    'OK'   { Write-Host $line -ForegroundColor Green }
    default { Write-Host $line }
  }
}
function Fail-Log([string]$Message) { $script:failed = $true; Write-Log $Message 'FAIL' }
function Block-Log([string]$Message) { $script:blocked = $true; Write-Log $Message 'FAIL' }

# ---------- 通用 ----------
# 注意：Windows PowerShell 5.1 下 Start-Process -PassThru 拿不到 ExitCode（实测为空），
# 这里统一用 System.Diagnostics.Process 直起（退出码可靠），输出用 ReadToEndAsync 并发读，避免管道死锁。
function Invoke-CmdCapture([string]$Exe, [string[]]$CmdArgs, [string]$WorkDir, [int]$TimeoutMs = 60000) {
  $argString = ($CmdArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
  return (Invoke-ProcessCapture $Exe $argString $WorkDir $TimeoutMs)
}
function Invoke-ProcessCapture([string]$Exe, [string]$ArgString, [string]$WorkDir, [int]$TimeoutMs = 60000, [switch]$QuietWait) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe
  $psi.Arguments = $ArgString
  $psi.WorkingDirectory = $WorkDir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try { [void]$proc.Start() } catch { return @{ code = -1; out = ''; err = ('进程启动失败: ' + $_.Exception.Message); timedOut = $false } }
  $outTask = $proc.StandardOutput.ReadToEndAsync()
  $errTask = $proc.StandardError.ReadToEndAsync()
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $done = $false
  while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
    if ($proc.WaitForExit(2000)) { $done = $true; break }
    if (-not $QuietWait) {
      if (($sw.ElapsedMilliseconds % 15000) -lt 2000) { Write-Host '.' -NoNewline }
    }
  }
  if (-not $done) { Stop-ProcessTree $proc.Id; [void]$proc.WaitForExit(5000) }
  $out = ''; $err = ''
  try { $out = $outTask.Result } catch { }
  try { $err = $errTask.Result } catch { }
  $code = -1
  try { if ($proc.HasExited) { $code = $proc.ExitCode } } catch { }
  try { $proc.Dispose() } catch { }
  return @{ code = $code; out = $out; err = $err; timedOut = (-not $done) }
}
function Get-StreamTail([string]$Path, [int]$Lines = 8) {
  if (-not (Test-Path $Path)) { return '' }
  $all = [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)
  if ($all.Length -le $Lines) { return ($all -join "`n") }
  return (($all[($all.Length - $Lines)..($all.Length - 1)]) -join "`n")
}
function Test-Health([string]$base) {
  try {
    $r = Invoke-WebRequest -Uri ($base.TrimEnd('/') + '/api/health') -TimeoutSec 8 -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}
function Stop-ProcessTree([int]$Id) {
  try { & "$env:SystemRoot\System32\taskkill.exe" /PID $Id /T /F 2>$null | Out-Null } catch { }
}

# ---------- Playwright 探测 ----------
function Resolve-Playwright {
  # 返回 @{ ok; nodePath; version; source; note }
  $probe = Invoke-CmdCapture $nodeExe @('-e', "try{console.log(require.resolve('playwright'))}catch(e){process.exit(1)}") $repo 60000
  if ($probe.code -eq 0 -and $probe.out.Trim()) {
    return @{ ok = $true; nodePath = ''; version = ''; source = ('仓内 node_modules：' + $probe.out.Trim()); note = '' }
  }
  $candidates = New-Object System.Collections.ArrayList
  if ($PlaywrightNodePath) { [void]$candidates.Add($PlaywrightNodePath) }
  if ($env:NIGHTLY_PLAYWRIGHT_NODE_PATH) { [void]$candidates.Add($env:NIGHTLY_PLAYWRIGHT_NODE_PATH) }
  if ($env:NODE_PATH) { foreach ($p in ($env:NODE_PATH -split ';')) { if ($p.Trim()) { [void]$candidates.Add($p.Trim()) } } }
  [void]$candidates.Add('D:\todaycap\pw-mcp\node_modules')
  $picked = ''
  foreach ($c in $candidates) {
    if (Test-Path (Join-Path $c 'playwright\package.json')) { $picked = $c; break }
  }
  if (-not $picked) {
    return @{ ok = $false; nodePath = ''; version = ''; source = ''; note = '仓内无 playwright（package.json 无依赖、node_modules 无）→ 需装：npm i -D playwright（或 npx playwright install chromium）' }
  }
  $pkg = Join-Path $picked 'playwright\package.json'
  $ver = ''
  try { $ver = (Get-Content -Path $pkg -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { }
  return @{ ok = $true; nodePath = $picked; version = $ver; source = ('外部副本：' + $picked); note = '仓内缺 playwright（需装），本次借用外部已装副本' }
}
function Test-PlaywrightLaunch([string]$nodePath, [int]$TimeoutSec = 120) {
  $envBackup = $env:NODE_PATH
  try {
    if ($nodePath) { $env:NODE_PATH = $nodePath }
    $probe = Invoke-CmdCapture $nodeExe @('-e', "const{chromium}=require('playwright');chromium.launch().then(async b=>{await b.close();console.log('PLAYWRIGHT_OK')}).catch(e=>{console.error(String(e&&e.message||e));process.exit(1)})") $repo ($TimeoutSec * 1000)
    return @{ ok = ($probe.code -eq 0 -and $probe.out -match 'PLAYWRIGHT_OK'); out = ($probe.out + $probe.err).Trim() }
  } finally {
    $env:NODE_PATH = $envBackup
  }
}

# ---------- 计划任务 ----------
function Resolve-ScheduleLocalTime([string]$hhmm, [string]$tzName) {
  # 返回 @{ local = 'HH:mm'; note = '...' }
  if ($tzName -eq 'Local' -or -not $tzName) {
    return @{ local = $hhmm; note = ('按本机时区 ' + (Get-LocalTzName)) }
  }
  $tz = $null
  foreach ($id in @($tzName, 'China Standard Time', 'Asia/Shanghai')) {
    try { $tz = [TimeZoneInfo]::FindSystemTimeZoneById($id); break } catch { }
  }
  $nowLocal = Get-Date
  if ($null -eq $tz) {
    return @{ local = $hhmm; note = ('找不到时区 ' + $tzName + '，回退本机时区 ' + (Get-LocalTzName)) }
  }
  try {
    $span = [TimeSpan]::Parse($hhmm)
  } catch {
    return @{ local = $hhmm; note = ('-TaskTime 解析失败，按原样使用：' + $hhmm) }
  }
  $nowInTz = [TimeZoneInfo]::ConvertTime([DateTime]::UtcNow, $tz)
  $target = [DateTime]::SpecifyKind($nowInTz.Date.Add($span), [DateTimeKind]::Unspecified)
  if ($target -le $nowInTz) { $target = $target.AddDays(1) }
  $localTarget = [TimeZoneInfo]::ConvertTime($target, $tz, [TimeZoneInfo]::Local)
  return @{ local = $localTarget.ToString('HH:mm'); note = ('每天 ' + $hhmm + ' ' + $tz.Id + ' = 本机 ' + $localTarget.ToString('HH:mm') + '（时区 ' + (Get-LocalTzName) + '）') }
}
function Register-NightlyTask {
  $taskName = '\Tomorrow-NightlyE2E'
  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $action = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $scriptFullPath + '"'
  $sched = Resolve-ScheduleLocalTime $TaskTime $TaskTimeZone
  Write-Log ('注册计划任务 ' + $taskName + '：' + $sched.note)
  $createArgs = @('/create', '/tn', $taskName, '/sc', 'daily', '/st', $sched.local, '/tr', $action, '/f')
  & schtasks.exe @createArgs 2>&1 | ForEach-Object { Write-Host $_; if ($script:logFile) { Add-Content -Path $script:logFile -Value ('  [schtasks] ' + $_) -Encoding UTF8 } }
  $q = Invoke-CmdCapture 'schtasks.exe' @('/query', '/tn', $taskName, '/fo', 'LIST') '' 30000
  if ($q.code -eq 0) {
    Write-Log ('计划任务已注册：' + $taskName + '（触发器：' + $sched.note + '；仅当前用户登录时运行，与 Tomorrow-Backup 同口径）') 'OK'
    if ($script:logFile) { Add-Content -Path $script:logFile -Value $q.out -Encoding UTF8 }
    return $true
  }
  Write-Log ('计划任务注册后查询失败，请手动核对：schtasks /query /tn ' + $taskName) 'WARN'
  return $false
}
function Unregister-NightlyTask {
  $taskName = '\Tomorrow-NightlyE2E'
  & schtasks.exe /delete /tn $taskName /f 2>&1 | ForEach-Object { Write-Host $_ }
  Write-Log ('已请求删除计划任务 ' + $taskName)
}

# ---------- 主流程 ----------
$nodeExe = $null
$runDir = ''
$pw = $null
$suites = @()

try {
  Initialize-NightlyLog

  # 参数互斥检查
  if ($RegisterTask -and $UnregisterTask) { Block-Log '-RegisterTask 与 -UnregisterTask 不能同时用'; return }
  if ($RegisterTask) { [void](Register-NightlyTask); return }
  if ($UnregisterTask) { [void](Unregister-NightlyTask); return }

  # 单实例锁
  $script:lockFile = Join-Path $LogDir '.nightly-e2e.lock'
  if (Test-Path $script:lockFile) {
    $oldPid = ($(Get-Content -Path $script:lockFile -ErrorAction SilentlyContinue | Select-Object -First 1))
    $alive = $false
    if ($oldPid -and $oldPid -match '^\d+$') { $alive = [bool](Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue) }
    if ($alive) { Block-Log ('已有 nightly 实例在跑（pid=' + $oldPid + '），本次退出避免并发踩缓存'); return }
    Remove-Item -Path $script:lockFile -Force -ErrorAction SilentlyContinue
  }
  Set-Content -Path $script:lockFile -Value $PID -Encoding ASCII

  # 0) 环境前置
  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $nodeExe) { Block-Log 'PATH 里找不到 node，无法跑真机测试'; return }
  $nodeVer = (& $nodeExe -v) 2>&1
  Write-Log ('node=' + $nodeVer + '  仓=' + $repo)
  $gitHead = ''
  try {
    $g = Invoke-CmdCapture 'git.exe' @('-C', $repo, 'rev-parse', '--short', 'HEAD') $repo 20000
    if ($g.code -eq 0) { $gitHead = $g.out.Trim() }
    $g2 = Invoke-CmdCapture 'git.exe' @('-C', $repo, 'log', '-1', '--format=%s') $repo 20000
    if ($g2.code -eq 0 -and $gitHead) { Write-Log ('基线提交：' + $gitHead + ' ' + $g2.out.Trim()) } elseif ($gitHead) { Write-Log ('基线提交：' + $gitHead) }
  } catch { Write-Log '读 git HEAD 失败（不影响测试）' 'WARN' }

  # .env.local 真模型前置（只看键在不在，不打印值）
  $envFile = Join-Path $repo '.env.local'
  if (-not (Test-Path $envFile)) { Block-Log ('缺少 ' + $envFile + '：真模型与演示会话都没有配置，跑不了 keypath/everyday'); return }
  $envText = [System.IO.File]::ReadAllText($envFile, [System.Text.Encoding]::UTF8)
  $needKeys = @('DEEPSEEK_API_KEY', 'P5_SESSION_SECRET')
  $missing = @()
  foreach ($k in $needKeys) {
    if ($envText -notmatch ('(?m)^\s*' + [regex]::Escape($k) + '\s*=\s*\S+')) { $missing += $k }
  }
  if ($missing.Count -gt 0) { Block-Log ('.env.local 缺非空配置：' + ($missing -join ', ') + '（真模型/演示会话跑不了）'); return }
  Write-Log '.env.local 前置：DEEPSEEK_API_KEY / P5_SESSION_SECRET 均已配置（值不打印）'

  # 1) Playwright（仓内缺 → 借用外部副本或阻塞）
  $pw = Resolve-Playwright
  if (-not $pw.ok) { Block-Log ('Playwright 不可用：' + $pw.note); return }
  if ($pw.note) { Write-Log ('Playwright：' + $pw.note) 'WARN' }
  Write-Log ('Playwright 来源：' + $pw.source + $(if ($pw.version) { '  v' + $pw.version } else { '' }))
  $launch = Test-PlaywrightLaunch $pw.nodePath
  if (-not $launch.ok) { Block-Log ('Playwright 启动失败（浏览器未装/损坏）：' + $launch.out); return }
  Write-Log 'Playwright 自检：chromium 可启动' 'OK'

  # 2) 服务实例（复用已跑的，或自己起一个隔离实例）
  $base = $BaseUrl
  if (-not $base) { $base = ('http://127.0.0.1:' + $Port) }
  $base = $base.TrimEnd('/')
  Write-Log ('服务地址：' + $base)

  if (Test-Health $base) {
    Write-Log ('端口上已有可用实例，直接复用（本次不负责启停）：' + $base) 'WARN'
  } else {
    if ($BaseUrl) { Block-Log ('指定了 -BaseUrl 但该地址不健康：' + $base); return }
    $conflicts = @()
    try {
      $conflicts = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and ($_.CommandLine -match [regex]::Escape($repo)) -and ($_.CommandLine -match '(next(\.js)?\s+dev)|(start-demo\.cjs)')
      } | Select-Object -ExpandProperty ProcessId
    } catch { }
    if ($conflicts.Count -gt 0) {
      Block-Log ('同仓已有一个 dev/start-demo 实例在跑（pid=' + (($conflicts | ForEach-Object { $_ }) -join ',') + '），会抢 .next 缓存；等它停了再跑，或 -BaseUrl 指到它'); return
    }
    $portBusy = $null
    try { $portBusy = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Select-Object -First 1 } catch { }
    if ($portBusy) { Block-Log ('端口 ' + $Port + ' 已被 pid ' + $portBusy.OwningProcess + ' 占用且 /api/health 不健康；换 -Port 或先排查占用'); return }

    $runDir = Join-Path $DataDir $script:runStamp
    $runData = Join-Path $runDir 'data'
    New-Item -ItemType Directory -Force -Path $runData | Out-Null
    # 隔离数据目录：测试产生的记忆/任务/会话不写进仓 data/
    $env:PORT = [string]$Port
    $env:HOST = '127.0.0.1'
    $env:REAL_MODEL_ENABLED = '1'
    $env:TOMORROW_DEMO_SESSION = '1'
    $env:TOMORROW_AUTHN_ENABLED = '0'
    $env:TCK_CARD = '1'
    $env:SCHEDULER_ENABLED = '0'
    $env:STORE_DATA_DIR = $runData
    $env:TOMORROW_MEMORY_PATH = (Join-Path $runData 'memory.json')
    $env:TOMORROW_AUTHN_DB = (Join-Path $runDir 'authn.sqlite')
    $outLog = Join-Path $runDir 'server.out.log'
    $errLog = Join-Path $runDir 'server.err.log'
    Write-Log ('启动独立实例：node scripts\start-demo.cjs  PORT=' + $Port + '  数据目录=' + $runData)
    $script:serverProc = Start-Process -FilePath $nodeExe -ArgumentList '--max-old-space-size=8192 scripts\start-demo.cjs' -WorkingDirectory $repo -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru -NoNewWindow
    $script:startedServer = $true
    Write-Log ('实例 pid=' + $script:serverProc.Id + '，等 /api/health（最多 ' + $ServerStartTimeoutSec + 's）…')
    $ready = $false
    $deadline = (Get-Date).AddSeconds($ServerStartTimeoutSec)
    while ((Get-Date) -lt $deadline) {
      if ($script:serverProc.HasExited) { break }
      if (Test-Health $base) { $ready = $true; break }
      Start-Sleep -Seconds 2
    }
    if (-not $ready) {
      $tail = (Get-StreamTail $errLog 12) + "`n" + (Get-StreamTail $outLog 12)
      if ($script:logFile) { Add-Content -Path $script:logFile -Value ('  [server tail]' + "`n" + $tail) -Encoding UTF8 }
      Block-Log ('服务在 ' + $ServerStartTimeoutSec + 's 内没起来。server.err 尾部：' + (Get-StreamTail $errLog 4))
      return
    }
    Write-Log ('服务已就绪：' + $base + '（pid=' + $script:serverProc.Id + '）') 'OK'
  }

  # 预热首屏编译（Next dev 首次访问会现场编译，先点一次免得 e2e 首屏超时）
  $warmOk = $false
  try {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $wr = Invoke-WebRequest -Uri ($base + '/tomorrow.html') -TimeoutSec 300 -UseBasicParsing
    $sw.Stop()
    $warmOk = ($wr.StatusCode -eq 200)
    Write-Log ('首屏预热：HTTP ' + $wr.StatusCode + '，' + $sw.ElapsedMilliseconds + 'ms' + ($(if ($warmOk) { '' } else { '（非 200，继续跑但可能失败）' })))  $(if ($warmOk) { 'OK' } else { 'WARN' })
  } catch {
    Write-Log ('首屏预热失败（继续跑，e2e 会自己再试）：' + $_.Exception.Message) 'WARN'
  }

  # 3) 跑两条真机脚本
  if ($pw.nodePath) { $env:NODE_PATH = $pw.nodePath }
  $suiteDefs = @()
  if (-not $SkipKeypath) { $suiteDefs += @{ name = 'keypath'; script = (Join-Path $repo 'scripts\keypath-e2e.cjs'); timeout = $KeypathTimeoutSec } }
  if (-not $SkipEveryday) { $suiteDefs += @{ name = 'everyday'; script = (Join-Path $repo 'scripts\everyday-e2e.cjs'); timeout = $EverydayTimeoutSec } }
  if ($suiteDefs.Count -eq 0) { Write-Log '两条都 -Skip 了，没东西可跑' 'WARN' }

  foreach ($suite in $suiteDefs) {
    $name = $suite.name
    Write-Log ('—— 开始 ' + $name + '：node ' + $suite.script + ' ' + $base + '（超时 ' + $suite.timeout + 's）')
    if ($script:logFile) { Add-Content -Path $script:logFile -Value ('----- [' + $name + '] 输出开始 -----') -Encoding UTF8 }
    $argString = '--max-old-space-size=4096 "' + $suite.script + '" "' + $base + '"'
    $r = Invoke-ProcessCapture $nodeExe $argString $repo ($suite.timeout * 1000)
    $code = $r.code
    if ($r.timedOut) { Write-Log ('[' + $name + '] 超过 ' + $suite.timeout + 's 未结束，已强杀（计失败）') 'FAIL' }
    $lines = @()
    if ($r.out) { $lines += ($r.out -split "`r?`n") }
    if ($r.err) { $lines += ($r.err -split "`r?`n") }
    $p = 0; $f = 0; $xf = 0
    foreach ($ln in $lines) {
      $text = [string]$ln
      if ($text -match '^(PASS\s|✓)') { $p++ }
      if ($text -match '^FAIL\s') { $f++ }
      if ($text -match '^✗') { $xf++ }
      if ($script:logFile -and $text -ne '') { Add-Content -Path $script:logFile -Value ('  ' + $text) -Encoding UTF8 }
      if ($text -match '^(FAIL\s|✗)') { Write-Host ('  ' + $text) -ForegroundColor Red }
      elseif ($text -match '^PASS\s') { Write-Host ('  ' + $text) -ForegroundColor Green }
      elseif ($text -ne '') { Write-Host ('  ' + $text) }
    }
    if ($script:logFile) { Add-Content -Path $script:logFile -Value ('----- [' + $name + '] 输出结束（exit=' + $code + '）-----') -Encoding UTF8 }
    $summary = ''
    $sumLine = $lines | Where-Object { $_ -match '合计' } | Select-Object -Last 1
    if ($sumLine) { $summary = ([string]$sumLine).Trim() }
    $ok = ((-not $r.timedOut) -and $code -eq 0)
    if ($ok) {
      Write-Log ('[' + $name + '] PASS' + $(if ($summary) { '  ' + $summary } else { '' }) + $(if ($p -gt 0) { '  （PASS 行=' + $p + '）' } else { '' })) 'OK'
    } else {
      $failCount = $f + $xf
      Fail-Log ('[' + $name + '] FAIL  exit=' + $code + '  失败行=' + $failCount + $(if ($summary) { '  ' + $summary } else { '' }))
    }
    $suites += @{ name = $name; ok = $ok; code = $code; pass = $p; fail = ($f + $xf); summary = $summary }
  }

  # 4) 汇总
  Write-Log '============ 夜间真机回归汇总 ============'
  $allOk = $true
  foreach ($s in $suites) {
    $tag = if ($s.ok) { 'PASS' } else { 'FAIL' }
    if (-not $s.ok) { $allOk = $false }
    Write-Log ('  ' + $s.name.PadRight(9) + ' ' + $tag + '  exit=' + $s.code + '  PASS行=' + $s.pass + '  失败行=' + $s.fail + $(if ($s.summary) { '  ' + $s.summary } else { '' })) $(if ($s.ok) { 'OK' } else { 'FAIL' })
  }
  Write-Log ('  基线提交=' + $gitHead + '  Playwright=' + $pw.source)
  Write-Log ('  日志=' + $script:logFile)
  if ($allOk) {
    Write-Log '总判定：PASS —— 今晚真机回归全过' 'OK'
  } else {
    Fail-Log '总判定：FAIL —— 有用例失败，见上面红行与日志'
  }
} catch {
  Fail-Log ('脚本异常：' + $_.Exception.Message + '  @' + $_.InvocationInfo.PositionMessage)
} finally {
  # 只关自己起的实例；复用别人的不关
  if ($script:startedServer -and $script:serverProc -and -not $KeepServer) {
    try {
      if (-not $script:serverProc.HasExited) {
        Write-Log ('关闭本次实例 pid=' + $script:serverProc.Id)
        Stop-ProcessTree $script:serverProc.Id
        Start-Sleep -Milliseconds 800
      }
    } catch { }
  } elseif ($script:startedServer -and $KeepServer) {
    Write-Log ('-KeepServer：实例保留在 pid=' + $script:serverProc.Id + '（跑完请手动 taskkill /PID ' + $script:serverProc.Id + ' /T /F）') 'WARN'
  }
  # 保留最近 7 天运行数据，清理更老的
  try {
    if (Test-Path $DataDir) {
      Get-ChildItem -Path $DataDir -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -Skip 7 |
        ForEach-Object { Remove-Item -Path $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
    }
  } catch { }
  if ($script:lockFile -and (Test-Path $script:lockFile)) { Remove-Item -Path $script:lockFile -Force -ErrorAction SilentlyContinue }
  if ($script:logFile) {
    $verdict = if ($script:blocked) { 'BLOCKED(2)' } elseif ($script:failed) { 'FAIL(1)' } else { 'PASS(0)' }
    Add-Content -Path $script:logFile -Value ('[END ] 夜间真机回归 结束  verdict=' + $verdict + '  run=' + $script:runStamp) -Encoding UTF8
  }
  if ($script:blocked) { exit 2 }
  if ($script:failed) { exit 1 }
  exit 0
}
