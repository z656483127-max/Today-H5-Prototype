#requires -Version 5.1
<#
.SYNOPSIS
  Canonical 3803 restart entry (used by StabilityWatch and manual recovery).

.DESCRIPTION
  Fixes recovery drift found in the 2026-12-16 global review:
  the legacy C:\todaycap\start-3803.ps1 read env from the old worktree and
  wrote TOMORROW_BUILD_SHA=night-final. This script reads only the current
  demo .env.local, injects runtime switches, and starts server-3803.js.
  It does not write data, build, or start voice/cpolar/tick.
#>
param(
  [int]$Port = 3803,
  [int]$WaitSeconds = 45
)

$ErrorActionPreference = 'Stop'
$DEMO = 'D:\chatgpt today验证路径\demo-acceptance'
$NODE = 'D:\node.exe'
$REPO = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$HELPER = Join-Path $PSScriptRoot 'runtime-switches.ps1'
if (-not (Test-Path -LiteralPath $HELPER)) { throw "missing runtime-switches.ps1: $HELPER" }
. $HELPER

$envFile = Join-Path $DEMO '.env.local'
$mainEnv = Join-Path $REPO '.env.local'
if (-not (Test-Path -LiteralPath $envFile)) { throw "missing deploy env: $envFile" }
if (-not (Test-Path -LiteralPath (Join-Path $DEMO 'server-3803.js'))) { throw "missing deploy entry: $DEMO\server-3803.js" }

# Stop only the production server-3803.js process; leave other node/voice/cpolar alone.
$nodes = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -match 'server-3803\.js' }
foreach ($n in $nodes) {
  Stop-Process -Id $n.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Output ("stopped server-3803 pid=" + $n.ProcessId)
}
Start-Sleep -Seconds 2

# Same contract as sync-demo -Full: demo .env.local -> process env, then inject managed runtime switches.
foreach ($line in (Get-Content -LiteralPath $envFile -Encoding UTF8)) {
  $t = $line.Trim()
  if ($t.Length -eq 0 -or $t.StartsWith('#')) { continue }
  $eq = $t.IndexOf('=')
  if ($eq -le 0) { continue }
  [System.Environment]::SetEnvironmentVariable($t.Substring(0, $eq).Trim(), $t.Substring($eq + 1).Trim(), 'Process')
}
$rt = Resolve-RuntimeSwitches -DemoEnvPath $envFile -MainEnvPath $mainEnv
$null = Set-RuntimeSwitchProcessEnv -Resolution $rt
[System.Environment]::SetEnvironmentVariable('NODE_ENV', 'production', 'Process')
[System.Environment]::SetEnvironmentVariable('PORT', [string]$Port, 'Process')
[System.Environment]::SetEnvironmentVariable('TZ', 'Asia/Shanghai', 'Process')
[System.Environment]::SetEnvironmentVariable('NODE_OPTIONS', '--max-old-space-size=4096', 'Process')

$outLog = Join-Path $DEMO 'view-out.log'
$errLog = Join-Path $DEMO 'view-err.log'
$proc = Start-Process -FilePath $NODE -ArgumentList ('"' + $DEMO + '\server-3803.js"') -WorkingDirectory $DEMO -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru

$ok = $false
for ($i = 0; $i -lt [Math]::Max(1, $WaitSeconds); $i++) {
  Start-Sleep -Seconds 1
  if ($proc.HasExited) { break }
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:" + $Port + "/api/health") -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) { $ok = $true; break }
  } catch { }
}
if (-not $ok) {
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  $tail = ''
  try { $tail = (Get-Content -LiteralPath $errLog -Tail 6 -ErrorAction SilentlyContinue) -join ' | ' } catch { }
  throw ("3803 restart failed health check (pid=" + $proc.Id + "): " + $tail)
}
Write-Output ("3803 restarted ok pid=" + $proc.Id + " port=" + $Port + " source=demo-env+runtime-switches")
