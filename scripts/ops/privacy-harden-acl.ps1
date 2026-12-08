# privacy-harden-acl.ps1 —— 隐私 P0①：把 C:\todaycap 数据/备份/日志目录 ACL 收紧到
#   服务账户 + Administrators + SYSTEM（移除 BUILTIN\Users / Authenticated Users / CodexSandboxUsers 等非服务账户）
#
# 背景（xv6-privacy-compliance PR-01）：view-data / view-authn / backups / logs / push-dryrun
#   现为 BUILTIN\Users:(RX) + Authenticated Users:(RX)，本机任意账户（含启用的 CodexSandbox
#   Offline/Online）可读全量个人数据、密码哈希与密钥备份。
#
# 设计要点：
#   1) 幂等可复跑：脚本先判断每个对象是否已达标；未达标才执行 icacls 三步收紧，重复执行结果不变。
#   2) 不中断服务：三步顺序 = 先授目标账户显式 (F) → 再移除继承（去掉 Users/Authenticated Users）
#      → 最后给目录补 (OI)(CI)(F) 以便服务后续新建文件自动继承。全程不会出现"无任何 ACE"的空窗。
#   3) 可回滚：执行前把每个对象的 SDDL 存 JSON，-Rollback <file> 一键恢复。
#   4) 只动指定目录（默认 C:\todaycap 下 5 个敏感目录），不碰产品代码与数据库内容。
#
# 用法：
#   # 预览（不改）
#   powershell -ExecutionPolicy Bypass -File scripts\ops\privacy-harden-acl.ps1 -DryRun
#   # 执行（默认就是执行；可复跑）
#   powershell -ExecutionPolicy Bypass -File scripts\ops\privacy-harden-acl.ps1
#   # 只校验
#   powershell -ExecutionPolicy Bypass -File scripts\ops\privacy-harden-acl.ps1 -VerifyOnly
#   # 回滚
#   powershell -ExecutionPolicy Bypass -File scripts\ops\privacy-harden-acl.ps1 -Rollback C:\todaycap\logs\privacy-acl-backup-<ts>.json
#
# 注意：
#   - 必须用管理员 PowerShell 运行；服务账户默认取当前用户 + 正在运行的 server-3803.js 进程属主，
#     可用 -ServiceAccount 覆盖。发现运行中服务账户不在目标集合且未加 -Force 时拒绝执行（防误锁服务）。
#   - 默认不动 D:\...\demo-acceptance 目录（其 ACL 里有 Codex 沙箱授权，收紧可能影响其它工具链）；
#     需要时加 -IncludeDeployShare / -IncludeDeployEnv（后者只收紧 .env.local 单文件）。
#   - 本机 C:/D: BitLocker 仍为 Off，ACL 不能替代磁盘加密（见 scripts/ops/PRIVACY-P0-OPS.md 残留风险）。

param(
  [string[]]$Path = @(
    'C:\todaycap\view-data',
    'C:\todaycap\view-authn',
    'C:\todaycap\backups',
    'C:\todaycap\logs',
    'C:\todaycap\push-dryrun'
  ),
  [string[]]$ServiceAccount = @(),
  [switch]$DryRun,
  [switch]$VerifyOnly,
  [switch]$Force,
  [switch]$IncludeDeployShare,
  [switch]$IncludeDeployEnv,
  [string]$BackupFile = '',
  [string]$Rollback = '',
  [string]$ReportPath = '',
  [string]$LogDir = 'C:\todaycap\logs'
)

$ErrorActionPreference = 'Continue'
$DEPLOY = 'D:\chatgpt today验证路径\demo-acceptance'
$LOGDIR = $LogDir
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if ([string]::IsNullOrWhiteSpace($BackupFile)) { $BackupFile = Join-Path $LOGDIR ('privacy-acl-backup-' + $stamp + '.json') }
if ([string]::IsNullOrWhiteSpace($ReportPath)) { $ReportPath = Join-Path $LOGDIR ('privacy-harden-acl-' + $stamp + '.json') }

$script:LogLines = New-Object System.Collections.Generic.List[string]
function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  $script:LogLines.Add($line)
  Write-Host $line
}
function Flush-Log {
  try {
    if (-not (Test-Path $LOGDIR)) { New-Item -ItemType Directory -Force -Path $LOGDIR | Out-Null }
    $script:LogLines | Out-File (Join-Path $LOGDIR 'privacy-harden-acl.log') -Append -Encoding utf8
  } catch { }
}
function Write-JsonFile($path, $object) {
  $dir = Split-Path -Parent $path
  if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $json = $object | ConvertTo-Json -Depth 8
  [System.IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding($false)))
}

# ---------- 目标账户 ----------
function Resolve-Sid([string]$identity) {
  try { return (New-Object System.Security.Principal.NTAccount($identity)).Translate([System.Security.Principal.SecurityIdentifier]) } catch { return $null }
}
function New-Target([string]$identity, [string]$role) {
  $sid = Resolve-Sid $identity
  if ($null -eq $sid) { throw ('无法解析账户 SID: ' + $identity) }
  return [pscustomobject]@{ Name = $identity; Sid = $sid.Value; Role = $role }
}
function Get-RunningServerAccounts {
  $found = New-Object System.Collections.Generic.List[string]
  try {
    $procs = @(Get-WmiObject -Class Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and ($_.CommandLine -match 'server-3803\.js') })
    foreach ($p in $procs) {
      try {
        $owner = $p.GetOwner()
        if ($owner -and $owner.User) {
          $name = $owner.Domain + '\' + $owner.User
          if (-not $found.Contains($name)) { $found.Add($name) }
        }
      } catch { }
    }
  } catch { }
  return $found
}

$me = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object System.Security.Principal.WindowsPrincipal($me)
if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Say '❌ 需要管理员权限运行（当前进程不在 Administrators 角色）。'
  Flush-Log
  exit 2
}

$targets = New-Object System.Collections.Generic.List[object]
$targets.Add((New-Target 'BUILTIN\Administrators' 'builtin-admin'))
$targets.Add((New-Target 'NT AUTHORITY\SYSTEM' 'system'))
$serviceIdentities = New-Object System.Collections.Generic.List[string]
foreach ($identity in $ServiceAccount) { if ($identity) { $serviceIdentities.Add($identity) } }
foreach ($identity in (Get-RunningServerAccounts)) { if (-not $serviceIdentities.Contains($identity)) { $serviceIdentities.Add($identity) } }
if ($serviceIdentities.Count -eq 0) { $serviceIdentities.Add($me.Name) }
foreach ($identity in $serviceIdentities) {
  if (($targets | Where-Object { $_.Name -eq $identity }).Count -eq 0) {
    $t = New-Target $identity 'service-account'
    $targets.Add($t)
  }
}
foreach ($t in $targets) { Say ('[target] ' + $t.Role + ' = ' + $t.Name + ' (' + $t.Sid + ')') }

# 运行中服务账户必须在目标集合内（否则拒绝，防止把服务锁死）
$running = @(Get-RunningServerAccounts)
foreach ($r in $running) {
  if (($targets | Where-Object { $_.Sid -eq (Resolve-Sid $r).Value }).Count -eq 0) {
    if (-not $Force) {
      Say ('❌ 运行中的服务进程属主 ' + $r + ' 不在目标账户集合；如确认要排除，请加 -Force（危险）。')
      Flush-Log
      exit 2
    }
    Say ('⚠ 运行中的服务进程属主 ' + $r + ' 不在目标集合（已 -Force 继续）')
  }
}

$targetSids = @($targets | ForEach-Object { $_.Sid })
$targetNames = @($targets | ForEach-Object { $_.Name })
$grantFull = @($targets | ForEach-Object { '*' + $_.Sid + ':(F)' })
$grantInherit = @($targets | ForEach-Object { '*' + $_.Sid + ':(OI)(CI)(F)' })

# ---------- ACL 判定 ----------
function Get-ObjectIsDir([string]$p) {
  try { return (Get-Item -LiteralPath $p -Force -ErrorAction Stop).PSIsContainer } catch { return $false }
}
# 达标口径：DACL 内出现的主体必须全部属于目标集合（Allow + FullControl），且每个目标主体都在场；
#   目录还要求至少有一条可继承（OI+CI）规则（否则服务后续新建文件拿不到权限）。
#   注意：不要求每个对象都"显式断开继承"——服务新建的文件会以继承方式拿到同样的目标集合，
#   这也算达标，否则每天都会把新文件误报成"未收紧"。
function Test-AclTight($acl, [bool]$isDir) {
  if ($null -eq $acl) { return $false }
  $rules = @($acl.Access)
  if ($rules.Count -eq 0) { return $false }
  $wantInherit = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
  $sidsSeen = @{}
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { return $false }
    if ($rule.FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl) { return $false }
    try { $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { return $false }
    if ($targetSids -notcontains $sid) { return $false }
    if ($isDir) {
      if (($rule.InheritanceFlags -band $wantInherit) -eq $wantInherit) { $sidsSeen[$sid] = $true }
    } else {
      $sidsSeen[$sid] = $true
    }
  }
  foreach ($sid in $targetSids) { if (-not $sidsSeen.ContainsKey($sid)) { return $false } }
  return $true
}
function Get-Violations($acl, [bool]$isDir) {
  $bad = New-Object System.Collections.Generic.List[string]
  if ($null -eq $acl) { $bad.Add('ACL 不可读'); return $bad }
  $wantInherit = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
  foreach ($rule in @($acl.Access)) {
    try { $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $sid = '<unresolved>' }
    if ($targetSids -notcontains $sid) {
      $who = $rule.IdentityReference.Value
      $bad.Add(('非目标主体: ' + $who + ' (' + $sid + ') ' + $rule.FileSystemRights))
    }
  }
  foreach ($sid in $targetSids) {
    $matched = @($acl.Access | Where-Object {
      try {
        if ($_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $sid) { return $false }
        if ($isDir) { return (($_.InheritanceFlags -band $wantInherit) -eq $wantInherit) }
        return $true
      } catch { return $false }
    })
    if ($matched.Count -eq 0) { $bad.Add('缺少目标主体 SID ' + $sid + $(if ($isDir) { '（目录需可继承 ACE）' } else { '' })) }
  }
  return $bad
}
function Get-TargetObjects([string]$root) {
  $list = New-Object System.Collections.Generic.List[string]
  $list.Add($root)
  try {
    Get-ChildItem -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object { $list.Add($_.FullName) }
  } catch { }
  return $list
}
function Invoke-Icacls([string[]]$icaclsArgs) {
  $output = @(& icacls.exe @icaclsArgs 2>&1)
  return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Output = ($output -join "`n") }
}
function Get-FailedCount([string]$text) {
  $m = [regex]::Match($text, 'Failed processing\s+(\d+)')
  if ($m.Success) { return [int]$m.Groups[1].Value }
  return 0
}

# ---------- 回滚 ----------
function Invoke-Rollback([string]$file) {
  if (-not (Test-Path $file)) { Say ('❌ 回滚文件不存在: ' + $file); return 2 }
  $snapshot = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
  $items = @($snapshot.objects)
  Say ('[rollback] 从 ' + $file + ' 恢复 ' + $items.Count + ' 个对象 ACL')
  # 先文件后目录（按路径长度倒序），避免父目录恢复时覆盖子对象
  $sorted = $items | Sort-Object -Property @{ Expression = { $_.path.Length } } -Descending
  $failed = 0
  foreach ($item in $sorted) {
    try {
      if ($item.isDir) {
        $sec = New-Object System.Security.AccessControl.DirectorySecurity
      } else {
        $sec = New-Object System.Security.AccessControl.FileSecurity
      }
      $sec.SetSecurityDescriptorSddlForm($item.sddl)
      Set-Acl -LiteralPath $item.path -AclObject $sec
    } catch {
      $failed++
      Say ('  ❌ 恢复失败 ' + $item.path + ': ' + $_.Exception.Message)
    }
  }
  if ($failed -gt 0) { Say ('[rollback] 完成但 ' + $failed + ' 个对象失败'); return 1 }
  Say '[rollback] 完成'
  return 0
}

if ($Rollback.Length -gt 0) {
  $code = Invoke-Rollback $Rollback
  Flush-Log
  exit $code
}

# ---------- 主流程 ----------
$report = [pscustomobject]@{
  generatedAt = (Get-Date).ToString('o')
  host = [System.Net.Dns]::GetHostName()
  dryRun = [bool]$DryRun
  verifyOnly = [bool]$VerifyOnly
  targets = @($targets | ForEach-Object { [pscustomobject]@{ name = $_.Name; sid = $_.Sid; role = $_.Role } })
  roots = @()
  verification = $null
  backupFile = $BackupFile
  notes = @()
}

# 收集目标根
$roots = New-Object System.Collections.Generic.List[string]
foreach ($p in $Path) {
  if ($p -and (Test-Path $p)) { $roots.Add($p) } else { Say ('⚠ 跳过不存在的目录: ' + $p) }
}
if ($IncludeDeployShare -and (Test-Path $DEPLOY)) { $roots.Add($DEPLOY) }
$extraFiles = New-Object System.Collections.Generic.List[string]
if ($IncludeDeployEnv) {
  $envFile = Join-Path $DEPLOY '.env.local'
  if (Test-Path $envFile) { $extraFiles.Add($envFile) } else { Say ('⚠ 未找到部署 env 文件: ' + $envFile) }
}
if ($roots.Count -eq 0 -and $extraFiles.Count -eq 0) { Say '❌ 没有可处理的目标目录'; Flush-Log; exit 2 }
Say ('[roots] ' + ($roots -join ', ') + $(if ($extraFiles.Count -gt 0) { ' | files: ' + ($extraFiles -join ', ') } else { '' }))

# 枚举对象
$objects = New-Object System.Collections.Generic.List[object]
foreach ($root in $roots) {
  foreach ($p in (Get-TargetObjects $root)) {
    $objects.Add([pscustomobject]@{ path = $p; isDir = (Get-ObjectIsDir $p) })
  }
}
foreach ($f in $extraFiles) { $objects.Add([pscustomobject]@{ path = $f; isDir = $false }) }
Say ('[objects] 共 ' + $objects.Count + ' 个（目录/文件）')

# 预扫描：达标情况
$toChange = New-Object System.Collections.Generic.List[object]
$alreadyTight = 0
$unreadable = 0
foreach ($obj in $objects) {
  $acl = $null
  try { $acl = Get-Acl -LiteralPath $obj.path } catch { $unreadable++; continue }
  if (Test-AclTight $acl $obj.isDir) { $alreadyTight++ } else { $toChange.Add($obj) }
}
Say ('[pre] 已达标=' + $alreadyTight + ' 待收紧=' + $toChange.Count + ' 不可读=' + $unreadable)

if ($VerifyOnly) {
  $violations = @()
  foreach ($obj in $objects) {
    try {
      $acl = Get-Acl -LiteralPath $obj.path
      $bad = @(Get-Violations $acl $obj.isDir)
      if ($bad.Count -gt 0) { $violations += [pscustomobject]@{ path = $obj.path; isDir = $obj.isDir; problems = $bad } }
    } catch {
      $violations += [pscustomobject]@{ path = $obj.path; isDir = $obj.isDir; problems = @('读取 ACL 失败: ' + $_.Exception.Message) }
    }
  }
  $report.verification = [pscustomobject]@{ passed = ($violations.Count -eq 0); checkedObjects = $objects.Count; violations = $violations }
  Say ('[verify] ' + $(if ($violations.Count -eq 0) { '✅ 全部达标' } else { '❌ 违规 ' + $violations.Count + ' 个' }))
  Write-JsonFile $ReportPath $report
  Say ('[report] ' + $ReportPath)
  Flush-Log
  if ($violations.Count -eq 0) { exit 0 } else { exit 1 }
}

# 备份原始 ACL（SDDL），供回滚（仅当确有对象需要改动时才写）
$backupObjects = New-Object System.Collections.Generic.List[object]
if ($toChange.Count -gt 0) {
  foreach ($obj in $objects) {
    try {
      $acl = Get-Acl -LiteralPath $obj.path
      $backupObjects.Add([pscustomobject]@{ path = $obj.path; isDir = $obj.isDir; sddl = $acl.Sddl })
    } catch { Say ('⚠ 备份 ACL 失败（跳过）: ' + $obj.path) }
  }
}
if ((-not $DryRun) -and ($toChange.Count -gt 0)) {
  Write-JsonFile $BackupFile ([pscustomobject]@{ generatedAt = (Get-Date).ToString('o'); host = [System.Net.Dns]::GetHostName(); objects = $backupObjects })
  Say ('[backup] 原始 ACL 已存 ' + $BackupFile + '（' + $backupObjects.Count + ' 个对象）')
} else {
  $report.backupFile = ''
  if ($DryRun) { Say '[dry-run] 不写 ACL 备份文件' } else { Say '[apply] 全部已达标，无需备份/改动' }
}

# 执行：按根目录跑 icacls 三步（或用单文件 ACL 设置）
if ($DryRun) {
  foreach ($root in $roots) {
    $n = @($objects | Where-Object { $_.path -eq $root -or $_.path.StartsWith($root + '\') }).Count
    Say ('[dry-run] 将收紧 ' + $root + '（' + $n + ' 个对象）')
  }
  $report.roots = @($roots | ForEach-Object { [pscustomobject]@{ path = $_; objects = 0; changed = 0; alreadyTight = 0; failures = 0 } })
  Write-JsonFile $ReportPath $report
  Say ('[report] ' + $ReportPath)
  Flush-Log
  exit 0
}

$rootReports = New-Object System.Collections.Generic.List[object]
$toChangePaths = @{}
foreach ($o in $toChange) { $toChangePaths[$o.path] = $true }
foreach ($root in $roots) {
  $rootObjs = @($objects | Where-Object { $_.path -eq $root -or $_.path.StartsWith($root + '\') })
  $pending = @($rootObjs | Where-Object { $toChangePaths.ContainsKey($_.path) })
  $changed = 0
  $failures = 0
  if ($pending.Count -eq 0) {
    Say ('[apply] ' + $root + ' 已达标，跳过')
    $rootReports.Add([pscustomobject]@{ path = $root; objects = $rootObjs.Count; changed = 0; alreadyTight = $rootObjs.Count; failures = 0 })
    continue
  }
  Say ('[apply] ' + $root + '：收紧 ' + $pending.Count + ' / ' + $rootObjs.Count + ' 个对象')
  # 步骤1：先给所有对象授显式 (F)（此时继承的 Users 还在，不会出现空 ACL）
  $r1 = Invoke-Icacls (@($root, '/grant:r') + $grantFull + @('/T', '/C', '/Q'))
  # 步骤2：移除继承（去掉 BUILTIN\Users / Authenticated Users / CodexSandboxUsers 等）
  $r2 = Invoke-Icacls (@($root, '/inheritance:r', '/T', '/C', '/Q'))
  # 步骤3：目录补可继承 (OI)(CI)(F)，让服务后续新建文件自动继承（文件上该标志无效，保留步骤1的 (F)）
  $r3 = Invoke-Icacls (@($root, '/grant:r') + $grantInherit + @('/T', '/C', '/Q'))
  $failedTotal = (Get-FailedCount $r1.Output) + (Get-FailedCount $r2.Output) + (Get-FailedCount $r3.Output)
  if ($failedTotal -gt 0) { Say ('  ⚠ icacls 报告失败对象 ' + $failedTotal + ' 个（见下）'); $failures = $failedTotal }
  if ($r1.ExitCode -ne 0 -or $r2.ExitCode -ne 0 -or $r3.ExitCode -ne 0) {
    Say ('  ⚠ icacls 退出码 r1=' + $r1.ExitCode + ' r2=' + $r2.ExitCode + ' r3=' + $r3.ExitCode)
  }
  # 统计变化
  foreach ($obj in $rootObjs) {
    try {
      $acl = Get-Acl -LiteralPath $obj.path
      if (Test-AclTight $acl $obj.isDir) { $changed++ }
    } catch { $failures++ }
  }
  $rootReports.Add([pscustomobject]@{ path = $root; objects = $rootObjs.Count; changed = $changed; alreadyTight = ($rootObjs.Count - $changed); failures = $failures })
  Say ('  [apply] ' + $root + ' 达标 ' + $changed + '/' + $rootObjs.Count + '（失败 ' + $failures + '）')
}
foreach ($f in $extraFiles) {
  try {
    $acl = Get-Acl -LiteralPath $f
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in @($acl.Access)) { $acl.RemoveAccessRuleAll($rule) | Out-Null }
    foreach ($t in $targets) {
      $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        (New-Object System.Security.Principal.SecurityIdentifier($t.Sid)),
        [System.Security.AccessControl.FileSystemRights]::FullControl,
        [System.Security.AccessControl.InheritanceFlags]::None,
        [System.Security.AccessControl.PropagationFlags]::None,
        [System.Security.AccessControl.AccessControlType]::Allow)
      $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $f -AclObject $acl
    Say ('[apply] 单文件已收紧: ' + $f)
  } catch {
    Say ('  ❌ 单文件收紧失败 ' + $f + ': ' + $_.Exception.Message)
  }
}
$report.roots = $rootReports

# 最终校验
$violations = @()
foreach ($obj in $objects) {
  try {
    $acl = Get-Acl -LiteralPath $obj.path
    $bad = @(Get-Violations $acl $obj.isDir)
    if ($bad.Count -gt 0) { $violations += [pscustomobject]@{ path = $obj.path; isDir = $obj.isDir; problems = $bad } }
  } catch {
    $violations += [pscustomobject]@{ path = $obj.path; isDir = $obj.isDir; problems = @('读取 ACL 失败: ' + $_.Exception.Message) }
  }
}
$report.verification = [pscustomobject]@{ passed = ($violations.Count -eq 0); checkedObjects = $objects.Count; violations = $violations }
Write-JsonFile $ReportPath $report
if ($violations.Count -eq 0) {
  Say ('[verify] ✅ 全部达标（' + $objects.Count + ' 个对象，非目标主体=0）')
  Say ('[report] ' + $ReportPath)
  Flush-Log
  exit 0
}
Say ('[verify] ❌ 仍有违规 ' + $violations.Count + ' 个；原始 ACL 备份在 ' + $BackupFile)
Say ('         回滚命令: powershell -ExecutionPolicy Bypass -File ' + $PSCommandPath + ' -Rollback "' + $BackupFile + '"')
Say ('[report] ' + $ReportPath)
Flush-Log
exit 1
