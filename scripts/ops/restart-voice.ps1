#requires -Version 5.1
<#
.SYNOPSIS
  Canonical voice bridge (8091) recovery entry.

.DESCRIPTION
  Restarts only the voice bridge server.mjs using its own .env. Used by
  StabilityWatch when /healthz on 8091 is not 200. Does not touch 3803,
  cpolar, demo data, or the scheduler.
#>
param(
  [int]$Port = 8091,
  [int]$WaitSeconds = 20,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$VOICE = 'D:\chatgpt today验证路径\voice-bridge'
$NODE = 'D:\node.exe'
$server = Join-Path $VOICE 'server.mjs'
if (-not (Test-Path -LiteralPath $server)) { throw "missing voice bridge entry: $server" }

function Get-VoiceHealth {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:" + $Port + "/healthz") -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) { return 200 }
  } catch { }
  return 0
}
if (-not $Force -and (Get-VoiceHealth) -eq 200) { Write-Output ("voice bridge healthy port=" + $Port); return }

# Stop only the process owning the voice port.
$conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($conn) {
  Stop-Process -Id $conn.OwningProcess -Force -ErrorAction SilentlyContinue
  Write-Output ("stopped voice bridge pid=" + $conn.OwningProcess)
  Start-Sleep -Seconds 2
}

$envFile = Join-Path $VOICE '.env'
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in (Get-Content -LiteralPath $envFile -Encoding UTF8)) {
    $t = $line.Trim()
    if ($t.Length -eq 0 -or $t.StartsWith('#')) { continue }
    $eq = $t.IndexOf('=')
    if ($eq -le 0) { continue }
    [System.Environment]::SetEnvironmentVariable($t.Substring(0, $eq).Trim(), $t.Substring($eq + 1).Trim(), 'Process')
  }
}
[System.Environment]::SetEnvironmentVariable('PORT', [string]$Port, 'Process')
$proc = Start-Process -FilePath $NODE -ArgumentList ('"' + $server + '"') -WorkingDirectory $VOICE -RedirectStandardOutput (Join-Path $VOICE 'out.log') -RedirectStandardError (Join-Path $VOICE 'err.log') -WindowStyle Hidden -PassThru
$ok = $false
for ($i = 0; $i -lt [Math]::Max(1, $WaitSeconds); $i++) {
  Start-Sleep -Seconds 1
  if ($proc.HasExited) { break }
  if ((Get-VoiceHealth) -eq 200) { $ok = $true; break }
}
if (-not $ok) {
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  throw ("voice bridge restart failed health check (pid=" + $proc.Id + ")")
}
Write-Output ("voice bridge restarted ok pid=" + $proc.Id + " port=" + $Port)
