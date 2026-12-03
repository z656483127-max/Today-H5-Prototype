# Tomorrow 数据备份 / 恢复
# 备份: powershell -ExecutionPolicy Bypass -File C:\todaycap\backup.ps1
# 恢复: powershell -ExecutionPolicy Bypass -File C:\todaycap\backup.ps1 -Restore C:\todaycap\backups\<file>.zip

param(
  [string]$Restore = ''
)

$ErrorActionPreference = 'Continue'
$DATA = 'C:\todaycap\view-data'
$AUTHN = 'C:\todaycap\view-authn'
$DEMO = 'D:\chatgpt today验证路径\demo-acceptance'
$VOICE = 'D:\chatgpt today验证路径\voice-bridge'
$OUT = 'C:\todaycap\backups'
$LOGDIR = 'C:\todaycap\logs'
if (-not (Test-Path $LOGDIR)) { New-Item -ItemType Directory -Force -Path $LOGDIR | Out-Null }

function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  $line | Out-File (Join-Path $LOGDIR 'backup.log') -Append -Encoding utf8
  Write-Host $line
}

if ($Restore.Length -gt 0) {
  if (-not (Test-Path $Restore)) { Say ('备份文件不存在: ' + $Restore); exit 1 }
  Say ('恢复自: ' + $Restore)
  Say '请先停 3803（否则数据文件可能被占用）'
  $tmp = Join-Path $env:TEMP ('tomorrow-restore-' + (Get-Date -Format 'yyyyMMddHHmmss'))
  Expand-Archive -Path $Restore -DestinationPath $tmp -Force
  $src1 = Join-Path $tmp 'view-data'
  if (Test-Path $src1) { Copy-Item (Join-Path $src1 '*') $DATA -Recurse -Force; Say 'view-data 已恢复' }
  $src2 = Join-Path $tmp 'view-authn'
  if (Test-Path $src2) { Copy-Item (Join-Path $src2 '*') $AUTHN -Recurse -Force; Say 'view-authn 已恢复' }
  $src3 = Join-Path $tmp 'env\demo.env.local'
  if (Test-Path $src3) { Copy-Item $src3 (Join-Path $DEMO '.env.local') -Force; Say 'demo .env.local 已恢复' }
  $src4 = Join-Path $tmp 'env\voice.env'
  if (Test-Path $src4) { Copy-Item $src4 (Join-Path $VOICE '.env') -Force; Say 'voice .env 已恢复' }
  Say '恢复完成，请运行 start-all.ps1'
  exit 0
}

if (-not (Test-Path $OUT)) { New-Item -ItemType Directory -Force -Path $OUT | Out-Null }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$zip = Join-Path $OUT ('tomorrow-backup-' + $stamp + '.zip')
$tmp = Join-Path $env:TEMP ('tomorrow-backup-' + $stamp)
New-Item -ItemType Directory -Force -Path (Join-Path $tmp 'view-data') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $tmp 'view-authn') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $tmp 'env') | Out-Null

# 数据文件（跳过 sqlite 的 wal/shm 临时文件）
$files = Get-ChildItem $DATA -File -ErrorAction SilentlyContinue
foreach ($f in $files) {
  if ($f.Name.EndsWith('.wal')) { continue }
  if ($f.Name.EndsWith('.shm')) { continue }
  Copy-Item $f.FullName (Join-Path $tmp 'view-data') -Force
}
$authnFiles = Get-ChildItem $AUTHN -File -ErrorAction SilentlyContinue
foreach ($f in $authnFiles) {
  if ($f.Name.EndsWith('.wal')) { continue }
  if ($f.Name.EndsWith('.shm')) { continue }
  Copy-Item $f.FullName (Join-Path $tmp 'view-authn') -Force
}
if (Test-Path (Join-Path $DEMO '.env.local')) { Copy-Item (Join-Path $DEMO '.env.local') (Join-Path $tmp 'env\demo.env.local') -Force }
if (Test-Path (Join-Path $VOICE '.env')) { Copy-Item (Join-Path $VOICE '.env') (Join-Path $tmp 'env\voice.env') -Force }

Compress-Archive -Path (Join-Path $tmp '*') -DestinationPath $zip -Force
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
$sizeKB = [math]::Round((Get-Item $zip).Length / 1024, 1)
Say ('备份完成: ' + $zip + ' (' + $sizeKB + ' KB)')

# 保留最近 20 份
$all = Get-ChildItem $OUT -Filter 'tomorrow-backup-*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
if ($all.Count -gt 20) {
  $old = $all | Select-Object -Skip 20
  foreach ($o in $old) { Remove-Item $o.FullName -Force -ErrorAction SilentlyContinue }
  Say ('已清理 ' + $old.Count + ' 份旧备份')
}
