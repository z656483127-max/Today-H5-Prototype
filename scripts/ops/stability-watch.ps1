# Read-only probes for the existing StabilityWatch task. No service restart here.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$DataDir,
  [Parameter(Mandatory=$true)][string]$BackupDir,
  [string]$Node = 'D:\node.exe'
)
$ErrorActionPreference = 'Stop'
$info = Get-ScheduledTaskInfo -TaskName 'Tomorrow-NightlyE2E' -ErrorAction SilentlyContinue
$result = 'missing'
$when = '0'
if ($info) {
  $result = [string]$info.LastTaskResult
  $when = [string]([DateTimeOffset]$info.LastRunTime).ToUnixTimeMilliseconds()
}
$previous = $env:STORE_DATA_DIR
try {
  $env:STORE_DATA_DIR = (Resolve-Path -LiteralPath $DataDir).Path
  & $Node (Join-Path $PSScriptRoot 'stability-watch.mjs') $BackupDir $result $when
  $code = $LASTEXITCODE
} finally {
  $env:STORE_DATA_DIR = $previous
}
exit $code
