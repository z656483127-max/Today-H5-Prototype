# backup.ps1 —— Tomorrow 数据备份 / 恢复（隐私 P0②③ 修复版，2026-12-07）
#
# 变更（相对旧版）：
#   ① 数据/密钥分离：主备份 zip 只含 view-data（业务数据），不再包含 view-authn 与 env 密钥。
#   ② 密钥单独加密：view-authn + 部署 env 打到单独的 secrets zip，再用 Windows DPAPI 加密成
#      tomorrow-secrets-*.zip.dpapi（默认 LocalMachine scope，本机 SYSTEM/Administrator 可解；
#      不再以明文落盘）。secrets 目录单独收紧 ACL（Administrators + SYSTEM + 当前服务账户）。
#   ③ SQLite 一致性：备份前先 checkpoint（尽量把 WAL 落盘），DB 用 VACUUM INTO 生成一致性快照；
#      不再直接 copy app.sqlite 而漏掉 -wal（旧版后缀判断写成 ".wal"，与真实 "-wal" 不匹配）。
#   ④ 递归备份子目录（旧版只 copy view-data 顶层文件，tck/、artifacts/ 实际没进备份）。
#   ⑤ 恢复兼容：-Restore 仍可恢复旧 zip（内含 view-authn/env 时给出明文密钥告警）；
#      新密钥备份用 -RestoreSecrets 恢复。
#
# 用法：
#   备份:   powershell -ExecutionPolicy Bypass -File C:\todaycap\backup.ps1
#   只备份数据、不备份密钥:  ... backup.ps1 -NoSecrets
#   预览:   ... backup.ps1 -DryRun
#   恢复数据:  ... backup.ps1 -Restore C:\todaycap\backups\tomorrow-backup-YYYYMMDD-HHmmss.zip
#   恢复密钥:  ... backup.ps1 -RestoreSecrets C:\todaycap\backups\secrets\tomorrow-secrets-YYYYMMDD-HHmmss.zip.dpapi
#
# 说明：本脚本是运维脚本，不改产品代码；DPAPI LocalMachine 加密的恢复依赖本机 DPAPI 密钥，
#       换机/重装系统前必须另行离线保存 env 密钥（见 scripts/ops/PRIVACY-P0-OPS.md）。

param(
  [string]$Restore = '',
  [string]$RestoreSecrets = '',
  [switch]$NoSecrets,
  [switch]$DryRun,
  [string]$DataDir = 'C:\todaycap\view-data',
  [string]$AuthnDir = 'C:\todaycap\view-authn',
  [string]$DemoDir = 'D:\chatgpt today验证路径\demo-acceptance',
  [string]$VoiceDir = 'D:\chatgpt today验证路径\voice-bridge',
  [string]$OutDir = 'C:\todaycap\backups',
  [string]$LogDir = 'C:\todaycap\logs',
  [int]$KeepData = 20,
  [int]$KeepSecrets = 5
)

$ErrorActionPreference = 'Continue'
$REPO = 'C:\Users\Administrator\Desktop\Today-H5-Prototype'
$SecretsDir = Join-Path $OutDir 'secrets'

# node / sqlite-checkpoint 位置（部署目录优先，仓库路径降级）
$NODE = 'D:\node.exe'
if (-not (Test-Path $NODE)) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCmd) { $NODE = $nodeCmd.Source } else { $NODE = '' }
}
$CheckpointScript = Join-Path $PSScriptRoot 'sqlite-checkpoint.mjs'
if (-not (Test-Path $CheckpointScript)) { $CheckpointScript = Join-Path $REPO 'scripts\ops\sqlite-checkpoint.mjs' }
if (-not (Test-Path $CheckpointScript)) { $CheckpointScript = '' }

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }
function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  try { $line | Out-File (Join-Path $LogDir 'backup.log') -Append -Encoding utf8 } catch { }
  Write-Host $line
}

function Test-IsAdmin {
  $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $p = New-Object System.Security.Principal.WindowsPrincipal($id)
  return $p.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

# 把 secrets 目录 ACL 收紧到 Administrators + SYSTEM + 当前服务账户（幂等）
function Set-PrivateDirAcl([string]$dir) {
  try {
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $grants = @('*S-1-5-32-544:(OI)(CI)(F)', '*S-1-5-18:(OI)(CI)(F)', ($me + ':(OI)(CI)(F)'))
    $out = & icacls.exe @($dir, '/inheritance:r', '/grant:r') @($grants) @('/C', '/Q') 2>&1
    if ($LASTEXITCODE -ne 0) { Say ('⚠ secrets 目录 ACL 收紧失败（' + ($out -join ' ') + '）') }
  } catch { Say ('⚠ secrets 目录 ACL 收紧异常: ' + $_.Exception.Message) }
}

function Invoke-Checkpoint {
  if (-not $CheckpointScript -or -not $NODE) { return $null }
  try {
    $out = & $NODE '--disable-warning=ExperimentalWarning' $CheckpointScript 'checkpoint' '--mode' 'truncate' '--data-dir' $DataDir '--authn-dir' $AuthnDir '--json' 2>$null
    $text = ($out | Out-String).Trim()
    if (-not $text) { return $null }
    return ($text | ConvertFrom-Json)
  } catch { return $null }
}

function Invoke-SqliteSnapshot([string]$src, [string]$dst) {
  if (-not $CheckpointScript -or -not $NODE) { return $false }
  try {
    $out = & $NODE '--disable-warning=ExperimentalWarning' $CheckpointScript 'snapshot' '--db' $src '--out' $dst '--json' 2>$null
    $text = ($out | Out-String).Trim()
    if (-not $text) { return $false }
    $parsed = $text | ConvertFrom-Json
    return [bool]$parsed.ok
  } catch { return $false }
}

function Protect-Dpapi([string]$src, [string]$dst) {
  Add-Type -AssemblyName System.Security | Out-Null
  $bytes = [System.IO.File]::ReadAllBytes($src)
  $scope = [System.Security.Cryptography.DataProtectionScope]::LocalMachine
  $protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)
  [System.IO.File]::WriteAllBytes($dst, $protected)
}
function Unprotect-Dpapi([string]$src, [string]$dst) {
  Add-Type -AssemblyName System.Security | Out-Null
  $bytes = [System.IO.File]::ReadAllBytes($src)
  $scope = [System.Security.Cryptography.DataProtectionScope]::LocalMachine
  $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope)
  [System.IO.File]::WriteAllBytes($dst, $plain)
}

function Get-ZipEntries([string]$zip) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem | Out-Null
  $archive = [System.IO.Compression.ZipFile]::OpenRead($zip)
  try {
    return @($archive.Entries | ForEach-Object { $_.FullName })
  } finally {
    $archive.Dispose()
  }
}

function Ensure-ParentDir([string]$file) {
  $dir = Split-Path -Parent $file
  if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
}

# ================= 恢复 =================
if ($Restore.Length -gt 0) {
  if ($Restore -match '\.dpapi$') { Say '❌ .dpapi 是密钥备份，请用 -RestoreSecrets 恢复'; exit 2 }
  if (-not (Test-Path $Restore)) { Say ('备份文件不存在: ' + $Restore); exit 1 }
  Say ('恢复数据自: ' + $Restore)
  Say '请先停 3803（否则数据文件可能被占用）'
  $tmp = Join-Path $env:TEMP ('tomorrow-restore-' + (Get-Date -Format 'yyyyMMddHHmmss'))
  if ($DryRun) { Say '[dry-run] 将解包 ' + $Restore + ' 到 ' + $tmp + ' 并恢复 view-data'; exit 0 }
  try {
    Expand-Archive -Path $Restore -DestinationPath $tmp -Force
    $entries = @(Get-ChildItem $tmp -Force | ForEach-Object { $_.Name })
    $src1 = Join-Path $tmp 'view-data'
    if (Test-Path $src1) { New-Item -ItemType Directory -Force -Path $DataDir | Out-Null; Copy-Item (Join-Path $src1 '*') $DataDir -Recurse -Force; Say 'view-data 已恢复' } else { Say '⚠ zip 中无 view-data' }
    # 旧版 zip 兼容：含 view-authn / env（明文密钥）时给出显式告警
    $src2 = Join-Path $tmp 'view-authn'
    if (Test-Path $src2) { New-Item -ItemType Directory -Force -Path $AuthnDir | Out-Null; Copy-Item (Join-Path $src2 '*') $AuthnDir -Recurse -Force; Say '⚠ 旧版备份含 view-authn（明文）已恢复；请轮换密钥并改用 -RestoreSecrets' }
    $src3 = Join-Path $tmp 'env\demo.env.local'
    if (Test-Path $src3) { New-Item -ItemType Directory -Force -Path $DemoDir | Out-Null; Copy-Item $src3 (Join-Path $DemoDir '.env.local') -Force; Say '⚠ 旧版备份含 demo .env.local（明文密钥）已恢复；请轮换密钥' }
    $src4 = Join-Path $tmp 'env\voice.env'
    if (Test-Path $src4) { New-Item -ItemType Directory -Force -Path $VoiceDir | Out-Null; Copy-Item $src4 (Join-Path $VoiceDir '.env') -Force; Say '⚠ 旧版备份含 voice .env（明文密钥）已恢复；请轮换密钥' }
    Say '恢复完成，请运行 start-all.ps1'
  } catch {
    Say ('❌ 恢复失败: ' + $_.Exception.Message)
    exit 1
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
  exit 0
}

if ($RestoreSecrets.Length -gt 0) {
  if (-not (Test-Path $RestoreSecrets)) { Say ('密钥备份不存在: ' + $RestoreSecrets); exit 1 }
  Say ('恢复密钥自: ' + $RestoreSecrets)
  if ($DryRun) { Say '[dry-run] 将 DPAPI 解密并恢复 view-authn/env'; exit 0 }
  $tmp = Join-Path $env:TEMP ('tomorrow-secrets-restore-' + (Get-Date -Format 'yyyyMMddHHmmss'))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  try {
    $plainZip = Join-Path $tmp 'secrets.zip'
    Unprotect-Dpapi $RestoreSecrets $plainZip
    Expand-Archive -Path $plainZip -DestinationPath $tmp -Force
    Remove-Item $plainZip -Force -ErrorAction SilentlyContinue
    $src1 = Join-Path $tmp 'view-authn'
    if (Test-Path $src1) { New-Item -ItemType Directory -Force -Path $AuthnDir | Out-Null; Copy-Item (Join-Path $src1 '*') $AuthnDir -Recurse -Force; Say 'view-authn 已恢复' }
    $src2 = Join-Path $tmp 'env\demo.env.local'
    if (Test-Path $src2) { New-Item -ItemType Directory -Force -Path $DemoDir | Out-Null; Copy-Item $src2 (Join-Path $DemoDir '.env.local') -Force; Say 'demo .env.local 已恢复' }
    $src3 = Join-Path $tmp 'env\voice.env'
    if (Test-Path $src3) { New-Item -ItemType Directory -Force -Path $VoiceDir | Out-Null; Copy-Item $src3 (Join-Path $VoiceDir '.env') -Force; Say 'voice .env 已恢复' }
    Say '密钥恢复完成，请运行 start-all.ps1'
  } catch {
    Say ('❌ 密钥恢复失败: ' + $_.Exception.Message)
    exit 1
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
  exit 0
}

# ================= 备份 =================
if (-not (Test-IsAdmin)) { Say '❌ 需要管理员权限（要读写 C:\todaycap 并设置 secrets ACL）'; exit 2 }
if (-not (Test-Path $DataDir)) { Say ('❌ 数据目录不存在: ' + $DataDir); exit 1 }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }
$zipData = Join-Path $OutDir ('tomorrow-backup-' + $stamp + '.zip')
$zipSecretsFile = Join-Path $SecretsDir ('tomorrow-secrets-' + $stamp + '.zip.dpapi')
$tmp = Join-Path $env:TEMP ('tomorrow-backup-' + $stamp)

Say ('开始备份' + $(if ($DryRun) { '（dry-run）' } else { '' }) + '：data=' + $DataDir + ' out=' + $OutDir)
if ($NoSecrets) { Say '[secrets] -NoSecrets：本次不备份 view-authn/env（密钥单独离线保存）' }

# 1) WAL checkpoint（P0②：定期把 WAL 落盘；服务在运行时 busy 也继续，不阻塞备份）
$ckpt = Invoke-Checkpoint
if ($ckpt -and $ckpt.databases) {
  foreach ($d in $ckpt.databases) {
    if ($d.skipped) { Say ('[wal] ' + $d.db + ' 跳过（' + $d.skipped + '）') }
    elseif ($d.error) { Say ('[wal] ⚠ ' + $d.db + ' checkpoint 失败: ' + $d.error) }
    else { Say ('[wal] ' + $d.db + ' mode=' + $d.mode + ' busy=' + $d.busy + ' wal=' + $d.walBytesBefore + 'B->' + $d.walBytesAfter + 'B') }
  }
} else {
  Say '[wal] ⚠ 未能执行 WAL checkpoint（sqlite-checkpoint.mjs 或 node 不可用），继续备份'
}

if ($DryRun) {
  $count = @(Get-ChildItem $DataDir -Recurse -File -Force -ErrorAction SilentlyContinue).Count
  Say ('[dry-run] 将备份 view-data 文件数≈' + $count + '，主 zip=' + $zipData)
  Say ('[dry-run] 密钥备份=' + $(if ($NoSecrets) { '跳过' } else { $zipSecretsFile }))
  Say ('[dry-run] 保留策略: data=' + $KeepData + ' secrets=' + $KeepSecrets)
  exit 0
}

New-Item -ItemType Directory -Force -Path (Join-Path $tmp 'view-data') | Out-Null
$snapshotOk = 0
$snapshotFallback = 0
$copiedFiles = 0
$manifestFiles = New-Object System.Collections.Generic.List[object]

try {
  $files = @(Get-ChildItem -LiteralPath $DataDir -Recurse -File -Force -ErrorAction SilentlyContinue)
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($DataDir.Length).TrimStart('\')
    $name = $f.Name
    # 排除 SQLite 临时文件（真实后缀是 -wal / -shm）
    if ($name -match '-(wal|shm)$') { continue }
    if ($name -match '\.(db-journal|tmp)$') { continue }
    $dst = Join-Path (Join-Path $tmp 'view-data') $rel
    Ensure-ParentDir $dst
    if ($name -match '\.sqlite$') {
      if (Invoke-SqliteSnapshot $f.FullName $dst) {
        $snapshotOk++
        $manifestFiles.Add([pscustomobject]@{ path = $rel; bytes = (Get-Item $dst).Length; method = 'vacuum-into' })
      } else {
        Copy-Item -LiteralPath $f.FullName -Destination $dst -Force
        $snapshotFallback++
        $manifestFiles.Add([pscustomobject]@{ path = $rel; bytes = (Get-Item $dst).Length; method = 'copy-fallback' })
      }
    } else {
      Copy-Item -LiteralPath $f.FullName -Destination $dst -Force
      $copiedFiles++
      $manifestFiles.Add([pscustomobject]@{ path = $rel; bytes = (Get-Item $dst).Length; method = 'copy' })
    }
  }
  Say ('[data] 文件 ' + ($copiedFiles + $snapshotOk + $snapshotFallback) + '：普通=' + $copiedFiles + ' sqlite快照=' + $snapshotOk + ' sqlite回退copy=' + $snapshotFallback)

  # 备份清单（不含任何密钥）
  $manifest = [pscustomobject]@{
    backupVersion = 2
    createdAt = (Get-Date).ToString('o')
    host = [System.Net.Dns]::GetHostName()
    dataDir = $DataDir
    sqliteMethod = 'VACUUM INTO'
    excludes = @('*-wal', '*-shm', '*.db-journal', '*.tmp', 'view-authn (secrets archive)', 'env (secrets archive)')
    fileCount = $manifestFiles.Count
    files = $manifestFiles
    secretsSeparated = (-not $NoSecrets)
    secretsNote = $(if ($NoSecrets) { 'not backed up (NoSecrets)' } else { 'DPAPI-encrypted, see secrets dir' })
  }
  $manifest | ConvertTo-Json -Depth 5 | Out-File (Join-Path $tmp 'backup-manifest.json') -Encoding utf8

  Compress-Archive -Path (Join-Path $tmp '*') -DestinationPath $zipData -Force
  if (-not (Test-Path $zipData)) { throw '数据 zip 未生成' }
  # 校验 zip：必须含 view-data，且绝不能含 view-authn / env
  $entries = @(Get-ZipEntries $zipData)
  $hasData = @($entries | Where-Object { $_ -like 'view-data\*' -or $_ -like 'view-data/*' }).Count -gt 0
  $hasSecretsInside = @($entries | Where-Object { $_ -like 'view-authn\*' -or $_ -like 'view-authn/*' -or $_ -like 'env\*' -or $_ -like 'env/*' }).Count
  if (-not $hasData) { throw '数据 zip 中无 view-data' }
  if ($hasSecretsInside -gt 0) { throw ('数据 zip 混入密钥条目 ' + $hasSecretsInside + ' 个（拒绝）') }
  $hash = (Get-FileHash -LiteralPath $zipData -Algorithm SHA256).Hash
  $sizeKB = [math]::Round((Get-Item $zipData).Length / 1024, 1)
  Say ('备份完成: ' + $zipData + ' (' + $sizeKB + ' KB, entries=' + $entries.Count + ', sha256=' + $hash.Substring(0, 16) + '...)')
} catch {
  Say ('❌ 数据备份失败: ' + $_.Exception.Message)
  Remove-Item $zipData -Force -ErrorAction SilentlyContinue
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  exit 1
}

# 2) 密钥独立备份（DPAPI 加密；默认开启，-NoSecrets 关闭）
if (-not $NoSecrets) {
  try {
    Set-PrivateDirAcl $SecretsDir
    $secTmp = Join-Path $tmp 'secrets'
    New-Item -ItemType Directory -Force -Path (Join-Path $secTmp 'view-authn') | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $secTmp 'env') | Out-Null
    $secretItems = 0
    if (Test-Path (Join-Path $AuthnDir 'authn.sqlite')) {
      if (Invoke-SqliteSnapshot (Join-Path $AuthnDir 'authn.sqlite') (Join-Path $secTmp 'view-authn\authn.sqlite')) { $secretItems++ }
      else { Copy-Item (Join-Path $AuthnDir 'authn.sqlite') (Join-Path $secTmp 'view-authn\authn.sqlite') -Force; $secretItems++ }
    }
    $demoEnv = Join-Path $DemoDir '.env.local'
    if (Test-Path $demoEnv) { Copy-Item $demoEnv (Join-Path $secTmp 'env\demo.env.local') -Force; $secretItems++ }
    $voiceEnv = Join-Path $VoiceDir '.env'
    if (Test-Path $voiceEnv) { Copy-Item $voiceEnv (Join-Path $secTmp 'env\voice.env') -Force; $secretItems++ }
    if ($secretItems -eq 0) {
      Say '[secrets] 未发现 view-authn/env，跳过密钥备份'
    } else {
      $plainZip = Join-Path $tmp 'secrets.zip'
      Compress-Archive -Path (Join-Path $secTmp '*') -DestinationPath $plainZip -Force
      Protect-Dpapi $plainZip $zipSecretsFile
      Remove-Item $plainZip -Force -ErrorAction SilentlyContinue
      $secSizeKB = [math]::Round((Get-Item $zipSecretsFile).Length / 1024, 1)
      Say ('[secrets] 密钥已加密备份: ' + $zipSecretsFile + ' (' + $secSizeKB + ' KB, items=' + $secretItems + ', dpapi=LocalMachine)')
      # 保留最近 N 份密钥备份
      $secAll = Get-ChildItem $SecretsDir -Filter 'tomorrow-secrets-*.zip.dpapi' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
      if ($secAll.Count -gt $KeepSecrets) {
        $secOld = $secAll | Select-Object -Skip $KeepSecrets
        foreach ($o in $secOld) { Remove-Item $o.FullName -Force -ErrorAction SilentlyContinue }
        Say ('[secrets] 已清理 ' + $secOld.Count + ' 份旧密钥备份')
      }
    }
  } catch {
    Say ('⚠ 密钥备份失败（数据备份已完成）: ' + $_.Exception.Message)
  }
}

Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

# 3) 保留最近 N 份数据备份
$all = Get-ChildItem $OutDir -Filter 'tomorrow-backup-*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
if ($all.Count -gt $KeepData) {
  $old = $all | Select-Object -Skip $KeepData
  foreach ($o in $old) { Remove-Item $o.FullName -Force -ErrorAction SilentlyContinue }
  Say ('已清理 ' + $old.Count + ' 份旧数据备份')
}
Say '备份任务结束'
exit 0
