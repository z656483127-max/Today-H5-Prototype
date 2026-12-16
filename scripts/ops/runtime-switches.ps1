#requires -Version 5.1
<#
.SYNOPSIS
  Tomorrow 运行态开关固化（D-P0）——唯一清单实现：解析 / 注入 / 启动后校验清单内的运行态开关。

.DESCRIPTION
  背景：TCK_CARD / TCK_PREGEN / QA_CARD_V2 / MANAGE_BYPASS / ROUTINES_TICK /
  TASK_REAPER_TICK / TOMORROW_EXTRACT_MODEL / TCK_DAILY_LIMIT / TOMORROW_AGENT_TASKS /
  TOMORROW_PROACTIVE_SHADOW / TOMORROW_VERIFIER / TOMORROW_RELATION_EXTRACT /
  TCK_SOURCE_CALENDAR / TCK_SOURCE_RELATIONS /
  TCK_SOURCE_VOICENOTES / PUSH_JUDGE_DRYRUN / TASK_RETRY_BACKOFF /
  TOMORROW_PROMPT_PREFIX_CACHE / REAL_OBSERVATION_ENABLED 这 19 个开关
  此前只存在于"人工启动 3803 的那个父 shell"的 env 或手工操作里：repo 部署脚本与 watchdog 都不注入，
  于是重启 / 换环境即回退（TCK 接口回 404、预生成停摆、QA v2 消失、后台任务开关回关……）。
  2026-12-09 清单受管化：LABEL_PRODUCER_ENABLED（部署单附 C 第 4 步）与盘点报告的 8 个
  「清单外线上已开」feature-flag 全部纳入本清单 — 8 键此前只在 demo .env.local、-Check 不覆盖；
  3 个 runtime 类聊天开关与 model 类 DEEPSEEK_THINKING 不进清单（口径见内测开关值文档 §13）。

  本文件是唯一清单实现，被三条重启路径 dot-source 复用：
    - scripts/ops/start-all.ps1               冷启动入口（计划任务 Tomorrow-StartAll）
    - scripts/ops/sync-demo.ps1               发布 / 重启入口
    - C:\todaycap\beta-watch\watch3803.ps1    崩溃自动拉起入口（部署侧补丁，见 checklist ⑥）
  清单值来源优先级：部署 demo .env.local > 主仓 .env.local > runtime-switches.json 固化默认值。
  .env.local 里只读取清单内的键；日志与产物也只写清单内键的值（不涉及任何密钥）。

  单独运行（运维排查 / 验收）：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\runtime-switches.ps1 -ResolveOnly
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\runtime-switches.ps1 -Check
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\runtime-switches.ps1 -Check -ProcessId 12345 -StartupLog C:\todaycap\logs\server-3803.20261207-xxxx.out.log

.EXAMPLE
  . .\runtime-switches.ps1
  $rt = Resolve-RuntimeSwitches -DemoEnvPath 'D:\chatgpt today验证路径\demo-acceptance\.env.local' -MainEnvPath 'C:\Users\Administrator\Desktop\Today-H5-Prototype\.env.local'
  Set-RuntimeSwitchProcessEnv -Resolution $rt
  Format-RuntimeSwitchSummary -Resolution $rt
#>
[CmdletBinding()]
param(
  # 以下参数带 Rt 前缀：本文件会被 watchdog / start-all dot-source，避免覆盖调用方的同名变量。
  [switch]$ResolveOnly,
  [switch]$Check,
  [string]$RtDemoEnvPath = 'D:\chatgpt today验证路径\demo-acceptance\.env.local',
  [string]$RtMainEnvPath = 'C:\Users\Administrator\Desktop\Today-H5-Prototype\.env.local',
  [string]$RtManifestPath = '',
  [string]$RtResolvedOutPath = 'C:\todaycap\logs\runtime-switches.resolved.json',
  [string]$RtVerifyReportPath = 'C:\todaycap\logs\runtime-switches.verify.log',
  [int]$RtListenPort = 3803,
  [int]$RtProcessId = 0,
  [string]$RtStartupLogPath = '',
  [string]$RtPythonExe = '',
  [string]$RtNodeExe = '',
  [string]$RtOverrideFile = '',
  [switch]$RtNoProcessEnvCheck
)

$script:RuntimeSwitchLibLoaded = $true
$script:RuntimeSwitchHelperDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($script:RuntimeSwitchHelperDir)) { $script:RuntimeSwitchHelperDir = (Get-Location).Path }

# 唯一开关清单（顺序 = 文档/日志顺序）。值默认取 runtime-switches.json，JSON 缺失时用下面保底值。
# 内测口径（2026-12-07 审核②校准，见 docs/plan/内测开关值-20261207.md）：
#   MANAGE_BYPASS=0（内部端点不暴露）+ ROUTINES_TICK=1 / TASK_REAPER_TICK=1（例程/租约独立显式开）
#   ——不得用 MANAGE_BYPASS=1 当"总开闸"，它会把管理队列恢复轮询/管理接口一并打开。
# 2026-12-08 追加（DSH #14）：TOMORROW_AGENT_TASKS=1 —— 后台任务（任务执行者）上线；代码默认 0，回滚改 0。
# 2026-12-08 INF-03/INF-06 追加：TCK_SOURCE_CALENDAR/RELATIONS/VOICENOTES=0（今天卡片补信息源三键，默认关；
#   要开关就改 1，改完重启；代码按 ==='1' 判定，注入 0 与未设置等价）；PUSH_JUDGE_DRYRUN=1（推送接 L1 判断层
#   观察期默认开，只记录不投递；**观察期结束开关** = 改 0 + 重启，真推路径原样保留）。
# 2026-12-09 KG-01 追加：TOMORROW_RELATION_EXTRACT=1 —— B3 图谱自动生长的「写」闸（记忆维护同一次调用顺带抽
#   「名字+关系叫法」写关系图）；代码默认 0，内测由本清单显式开；回滚 = 改 0 + 重启（只是不再新增边，已有边不删）。
# 2026-12-09 批次2（能力开启评估）：①TCK_SOURCE_CALENDAR/RELATIONS/VOICENOTES 由 0 改 1（补信息源三源上线，
#   只读本地存储、单源失败不拖垮整体；关回 0 = 与既有 3 源逐字一致）；②新增 TASK_RETRY_BACKOFF=1（只改失败
#   重排时机；默认关 = 立即重排逐字不变）、TOMORROW_PROMPT_PREFIX_CACHE=1（只多 prompt.cache 观察事件）、
#   REAL_OBSERVATION_ENABLED=1（真实天气/RSS 外呼门禁；失败显式降级）。清单 16→19 键。
# 2026-12-10 稳定性线：BRIEF_JOBS 不进本清单——它由代码默认开（BRIEF_JOBS=0 才关）+ 部署 .env.local 显式 1，
#   不再依赖 MANAGE_BYPASS 联动；原因见 server-3803.js 简报块的注释。
# 2026-12-10 全家桶开关登记（cc 复审 P0）：追加 TOMORROW_DS_FILES / TOMORROW_OCR_ENABLED /
#   TOMORROW_SUITE_WEB_TOOLS 三键（内测均 1）。三者代码口径 = 「≠'0' 即开」（默认开、有 DeepSeek key 才真外呼），
#   与 ASR/TTS 的「==='1' 才开」不同；清单写 1 = 把现网「默认开」固化成可审计值，回滚改 0 + 重启。清单 30 → 33 键。
# 2026-12-10 A1：追加 TOMORROW_RUNTIME_V1（底座第一期统一入口）——内测显式 1（统一入口回放/内测验证），
#   生产先关：代码默认 0，生产部署必须显式覆盖 0；回滚 = 改 0 + 重启即回旧路径（无数据迁移）。清单 34 → 35 键。
$script:RuntimeSwitchKeys = @(
  'TCK_CARD'
  'TCK_PREGEN'
  'QA_CARD_V2'
  'MANAGE_BYPASS'
  'ROUTINES_TICK'
  'TASK_REAPER_TICK'
  'TOMORROW_EXTRACT_MODEL'
  'TCK_DAILY_LIMIT'
  'TOMORROW_AGENT_TASKS'
  'TOMORROW_PROACTIVE_SHADOW'
  'TOMORROW_VERIFIER'
  'TOMORROW_RELATION_EXTRACT'
  'TCK_SOURCE_CALENDAR'
  'TCK_SOURCE_RELATIONS'
  'TCK_SOURCE_VOICENOTES'
  'PUSH_JUDGE_DRYRUN'
  'LABEL_PRODUCER_ENABLED'
  'CARD_SCHEMA_V2'
  'FEED_BATCHES'
  'REAL_MODEL_ENABLED'
  'TOMORROW_AUTHN_ENABLED'
  'TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK'
  'TOMORROW_AUTHN_ALLOW_HTTP_LAN'
  'TOMORROW_ASR_ENABLED'
  'TOMORROW_TTS_ENABLED'
  'TASK_RETRY_BACKOFF'
  'TOMORROW_PROMPT_PREFIX_CACHE'
  'REAL_OBSERVATION_ENABLED'
  'TOMORROW_MEMORY_AUTO_COMMIT'
  'TCK_SOURCE_SEASON'
  'TOMORROW_DS_FILES'
  'TOMORROW_OCR_ENABLED'
  'TOMORROW_SUITE_WEB_TOOLS'
  'TOMORROW_TASK_OFFICIAL_FETCH'
  'TOMORROW_RUNTIME_V1'
  'TOMORROW_PLAN_V1'
  'TOMORROW_QUALITY_V1'
  'TOMORROW_CHAT_TOOL_LOOP'
  'TOMORROW_CHAT_LOOP_MAX_MS'
  'TOMORROW_INTERRUPT_BUDGET'
  'TOMORROW_MEMORY_MERGE'
  'TOMORROW_EVAL_INBOX'
  'TOMORROW_CHAT_FILES'
  'TOMORROW_CALC_TOOLS'
  'TOMORROW_MEMORY_CHANGES'
  'TOMORROW_MEMORY_TASK_LINK'
  'TOMORROW_MEMORY_TOPICS'
  'TOMORROW_STORE_MESSAGES'
  'TOMORROW_SQLITE_PATH'
  'TOMORROW_CHAT_DETACH'
  'TOMORROW_CONNECTORS_V1'
  'TOMORROW_MODEL_FALLBACK'
  'TOMORROW_ACT_OUTCOME_V2'
  'TOMORROW_ADMISSION_STATE_V2'
  'TOMORROW_ADMISSION_VISIBILITY'
  'TOMORROW_DELIVERY_OUTCOME_JOURNAL'
  'TOMORROW_EVENT_CONTRACT_V2'
  'TOMORROW_FAIR_FEED'
  'TOMORROW_IMPORTANCE_DEFERRAL_MAX'
  'TOMORROW_IMPORTANCE_LEDGER'
  'TOMORROW_RELAY_V2'
  'TOMORROW_SOURCE_RUNS'
  'TOMORROW_STORE_USAGE'
  'TOMORROW_STORE_AGENT_TASKS'
  'TOMORROW_BUNDLE_LOOP'
  'TOMORROW_THRESHOLD_TUNE'
)
$script:RuntimeSwitchBuiltinDefaults = [ordered]@{
  'TCK_CARD' = '1'
  'TCK_PREGEN' = '1'
  'QA_CARD_V2' = '1'
  'MANAGE_BYPASS' = '0'
  'ROUTINES_TICK' = '1'
  'TASK_REAPER_TICK' = '1'
  'TOMORROW_EXTRACT_MODEL' = '1'
  'TCK_DAILY_LIMIT' = '12'
  'TOMORROW_AGENT_TASKS' = '1'
  'TOMORROW_PROACTIVE_SHADOW' = '1'
  'TOMORROW_VERIFIER' = '1'
  'TOMORROW_RELATION_EXTRACT' = '1'
  'TCK_SOURCE_CALENDAR' = '1'
  'TCK_SOURCE_RELATIONS' = '1'
  'TCK_SOURCE_VOICENOTES' = '1'
  'PUSH_JUDGE_DRYRUN' = '1'
  'LABEL_PRODUCER_ENABLED' = '1'
  'CARD_SCHEMA_V2' = '1'
  'FEED_BATCHES' = '1'
  'REAL_MODEL_ENABLED' = '1'
  'TOMORROW_AUTHN_ENABLED' = '1'
  'TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK' = '1'
  'TOMORROW_AUTHN_ALLOW_HTTP_LAN' = '1'
  'TOMORROW_ASR_ENABLED' = '1'
  'TOMORROW_TTS_ENABLED' = '1'
  'TASK_RETRY_BACKOFF' = '1'
  'TOMORROW_PROMPT_PREFIX_CACHE' = '1'
  'REAL_OBSERVATION_ENABLED' = '1'
  'TOMORROW_MEMORY_AUTO_COMMIT' = '1'
  'TCK_SOURCE_SEASON' = '1'
  'TOMORROW_DS_FILES' = '1'
  'TOMORROW_OCR_ENABLED' = '1'
  'TOMORROW_SUITE_WEB_TOOLS' = '1'
  'TOMORROW_TASK_OFFICIAL_FETCH' = '1'
  'TOMORROW_RUNTIME_V1' = '1'
  'TOMORROW_PLAN_V1' = '0'
  'TOMORROW_QUALITY_V1' = '1'
  'TOMORROW_CHAT_TOOL_LOOP' = '1'
  'TOMORROW_CHAT_LOOP_MAX_MS' = '120000'
  'TOMORROW_INTERRUPT_BUDGET' = '1'
  'TOMORROW_MEMORY_MERGE' = '1'
  'TOMORROW_EVAL_INBOX' = '1'
  'TOMORROW_CHAT_FILES' = '1'
  'TOMORROW_CALC_TOOLS' = '1'
  'TOMORROW_MEMORY_CHANGES' = '1'
  'TOMORROW_MEMORY_TASK_LINK' = '1'
  'TOMORROW_MEMORY_TOPICS' = '1'
  'TOMORROW_STORE_MESSAGES' = 'dual'
  'TOMORROW_SQLITE_PATH' = 'C:/todaycap/view-data/tomorrow.sqlite'
  'TOMORROW_CHAT_DETACH' = '1'
  'TOMORROW_CONNECTORS_V1' = '1'
  'TOMORROW_MODEL_FALLBACK' = '1'
  'TOMORROW_ACT_OUTCOME_V2' = '1'
  'TOMORROW_ADMISSION_STATE_V2' = '1'
  'TOMORROW_ADMISSION_VISIBILITY' = '1'
  'TOMORROW_DELIVERY_OUTCOME_JOURNAL' = '1'
  'TOMORROW_EVENT_CONTRACT_V2' = '1'
  'TOMORROW_FAIR_FEED' = '1'
  'TOMORROW_IMPORTANCE_DEFERRAL_MAX' = '3'
  'TOMORROW_IMPORTANCE_LEDGER' = '1'
  'TOMORROW_RELAY_V2' = '1'
  'TOMORROW_SOURCE_RUNS' = '1'
  'TOMORROW_STORE_USAGE' = 'dual'
  'TOMORROW_STORE_AGENT_TASKS' = 'dual'
  'TOMORROW_BUNDLE_LOOP' = '1'
  'TOMORROW_THRESHOLD_TUNE' = '1'
}

# ---------------------------------------------------------------------------
# 通用小工具
# ---------------------------------------------------------------------------
function Get-RtNowStamp {
  try {
    $cst = [System.TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time')
    $t = [System.TimeZoneInfo]::ConvertTimeFromUtc([DateTime]::UtcNow, $cst)
    return $t.ToString('yyyy-MM-dd HH:mm:ss') + ' +08:00'
  } catch {
    return (Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz')
  }
}

function Write-RtLine {
  param([string]$Text, [string]$LogFile = '', [switch]$Quiet)
  if (-not $Quiet) { Write-Host $Text }
  if (-not [string]::IsNullOrWhiteSpace($LogFile)) {
    try {
      $dir = Split-Path -Parent $LogFile
      if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
      Add-Content -Path $LogFile -Value ('[' + (Get-RtNowStamp) + '] ' + $Text) -Encoding UTF8
    } catch { }
  }
}

function Read-RtDotEnvMap {
  <# 读 .env.local：只做 key=value 解析（去引号），不落盘、不打印值。 #>
  param([string]$Path)
  $map = @{}
  if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path $Path)) { return $map }
  try {
    foreach ($raw in (Get-Content -Path $Path -Encoding UTF8 -ErrorAction Stop)) {
      $line = $raw.Trim()
      if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }
      $idx = $line.IndexOf('=')
      if ($idx -le 0) { continue }
      $k = $line.Substring(0, $idx).Trim()
      $v = $line.Substring($idx + 1).Trim()
      if ($v.Length -ge 2 -and (($v[0] -eq '"' -and $v[-1] -eq '"') -or ($v[0] -eq "'" -and $v[-1] -eq "'"))) {
        $v = $v.Substring(1, $v.Length - 2)
      }
      if ($k.Length -gt 0) { $map[$k] = $v }
    }
  } catch { }
  return $map
}

# ---------------------------------------------------------------------------
# H1（2026-12-15）：管理台热改 override（<STORE_DATA_DIR>/admin-runtime-overrides.json）
#   · B3 配置中心持久化 override 会在 3803 启动时由 runtimeOverrides.js 写进 process.env；
#     因此 restart 后 PEB 里这些键 = override 值，而不是部署解析值。
#   · 部署侧只读解析/核对逻辑放在 scripts/ops/runtime-overrides.cjs（Node 实现，可跨平台单测）：
#       inspect：只返回 allowlist 的 key/value + revision/updatedAt（不吐 baselines/history/actor/reason）；
#       verify ：override 键按 live==override（hot-override）比对，其余键仍按部署值（deploy-env）比对。
#   · override 文件不存在 = 无 override（不调用 helper，既有逐键校验路径逐字不变）；
#     文件存在但损坏/不可读 = fail-closed（不猜测 override 状态）。
# ---------------------------------------------------------------------------
function Get-RtNodeExe {
  param([string]$NodeExe = '')
  if (-not [string]::IsNullOrWhiteSpace($NodeExe) -and (Test-Path -LiteralPath $NodeExe -PathType Leaf)) { return $NodeExe }
  foreach ($cand in @('D:\node.exe')) {
    if (Test-Path -LiteralPath $cand -PathType Leaf) { return $cand }
  }
  $cmd = Get-Command 'node' -ErrorAction SilentlyContinue
  if ($null -ne $cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) { return $cmd.Source }
  return ''
}

function Get-RtActiveOverrides {
  <# 读取 DST 的 STORE_DATA_DIR/admin-runtime-overrides.json（STORE_DATA_DIR 从 demo .env.local 解析）。
     返回 Ok/Exists/Corrupt/OverrideFile/Revision/UpdatedAt/Overrides/HotKeys/Error；只读，不写盘。 #>
  param(
    [string]$DemoEnvPath = '',
    [hashtable]$DemoEnvMap = $null,
    [string]$NodeExe = '',
    [string]$OverrideFile = ''
  )
  $noOverride = [pscustomobject]@{
    Ok = $true; Exists = $false; Corrupt = $false; OverrideFile = ''; Revision = 0; UpdatedAt = $null
    Overrides = @(); HotKeys = @(); Error = ''
  }
  $path = $OverrideFile
  if ([string]::IsNullOrWhiteSpace($path)) {
    $map = $DemoEnvMap
    if ($null -eq $map) { $map = Read-RtDotEnvMap -Path $DemoEnvPath }
    $storeDir = ''
    if ($map.ContainsKey('STORE_DATA_DIR') -and -not [string]::IsNullOrWhiteSpace([string]$map['STORE_DATA_DIR'])) {
      $storeDir = [string]$map['STORE_DATA_DIR']
    }
    if (-not [string]::IsNullOrWhiteSpace($storeDir) -and $storeDir -notmatch '^[A-Za-z]:' -and -not $storeDir.StartsWith('\\') -and -not $storeDir.StartsWith('/')) {
      # 相对 STORE_DATA_DIR 与运行时同口径（相对 DST 根，即 demo .env.local 所在目录）；绝对路径原样使用。
      $envParent = Split-Path -Parent $DemoEnvPath
      if (-not [string]::IsNullOrWhiteSpace($envParent)) { $storeDir = Join-Path $envParent $storeDir }
    }
    if ([string]::IsNullOrWhiteSpace($storeDir) -and -not [string]::IsNullOrWhiteSpace($DemoEnvPath)) {
      $parent = Split-Path -Parent $DemoEnvPath
      if (-not [string]::IsNullOrWhiteSpace($parent)) { $storeDir = Join-Path $parent 'data' }
    }
    if ([string]::IsNullOrWhiteSpace($storeDir)) { return $noOverride }
    $path = Join-Path $storeDir 'admin-runtime-overrides.json'
  }
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    $noOverride.OverrideFile = $path
    return $noOverride
  }
  $fail = {
    param([string]$ErrorCode, [bool]$Corrupt)
    return [pscustomobject]@{
      Ok = $false; Exists = $true; Corrupt = $Corrupt; OverrideFile = $path; Revision = 0; UpdatedAt = $null
      Overrides = @(); HotKeys = @(); Error = $ErrorCode
    }
  }
  $helper = Join-Path $script:RuntimeSwitchHelperDir 'runtime-overrides.cjs'
  if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { return (& $fail 'helper-missing' $false) }
  $node = Get-RtNodeExe -NodeExe $NodeExe
  if ([string]::IsNullOrWhiteSpace($node) -or -not (Test-Path -LiteralPath $node -PathType Leaf)) { return (& $fail 'node-missing' $false) }
  try {
    $raw = & $node $helper inspect --override-file $path 2>$null
    $code = $LASTEXITCODE
    $line = ($raw | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($line)) { return (& $fail ('helper-empty-exit-' + $code) $false) }
    $j = $line | ConvertFrom-Json
    $list = @()
    foreach ($o in @($j.overrides)) { if ($null -ne $o) { $list += [pscustomobject]@{ key = [string]$o.key; value = [string]$o.value } } }
    return [pscustomobject]@{
      Ok = ($j.ok -eq $true)
      Exists = [bool]$j.exists
      Corrupt = [bool]$j.corrupt
      OverrideFile = $path
      Revision = [int]$j.revision
      UpdatedAt = $(if ($null -ne $j.updatedAt) { [string]$j.updatedAt } else { $null })
      Overrides = $list
      HotKeys = @($list | ForEach-Object { $_.key })
      Error = $(if ($null -ne $j.error) { [string]$j.error } else { '' })
    }
  } catch {
    return (& $fail ('helper-error') $false)
  }
}

function Format-RuntimeOverrideSummary {
  param($Overrides)
  if ($null -eq $Overrides) { return 'none' }
  if ($Overrides.Ok -eq $false) { return ('ERROR(' + [string]$Overrides.Error + ') @rev=' + [string]$Overrides.Revision) }
  if (-not $Overrides.Exists) { return 'none' }
  $items = @()
  foreach ($o in @($Overrides.Overrides)) { $items += ([string]$o.key + '=' + [string]$o.value) }
  $text = 'none'
  if ($items.Count -gt 0) { $text = ($items -join ', ') }
  return ('rev=' + [string]$Overrides.Revision + ' [' + $text + ']')
}

# 调 runtime-overrides.cjs verify：expected=部署解析值，live=PEB 读到的进程 env；stdin 传 JSON（全 ASCII）。
function Invoke-RtOverrideVerify {
  param([string]$NodeExe = '', [string]$OverrideFile = '', $Expected = $null, $Live = $null)
  $failed = {
    param([string]$ErrorCode)
    return [pscustomobject]@{ Ok = $false; Error = $ErrorCode; HotKeys = @(); Checks = @(); Mismatches = @(); CheckedKeys = 0; Revision = 0 }
  }
  $helper = Join-Path $script:RuntimeSwitchHelperDir 'runtime-overrides.cjs'
  if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { return (& $failed 'helper-missing') }
  $node = Get-RtNodeExe -NodeExe $NodeExe
  if ([string]::IsNullOrWhiteSpace($node) -or -not (Test-Path -LiteralPath $node -PathType Leaf)) { return (& $failed 'node-missing') }
  $oldEncoding = $OutputEncoding
  $inputFile = ''
  try {
    $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $payload = [ordered]@{ expected = $Expected; live = $Live } | ConvertTo-Json -Compress -Depth 6
    # 用临时文件传 JSON（避开 PowerShell 5.1/CI 管道编码与 BOM 造成的 invalid-stdin）。
    $inputFile = Join-Path ([System.IO.Path]::GetTempPath()) ('rt-override-' + [guid]::NewGuid().ToString('N') + '.json')
    [System.IO.File]::WriteAllText($inputFile, $payload, (New-Object System.Text.UTF8Encoding($false)))
    $raw = & $node $helper verify --override-file $OverrideFile --input-file $inputFile 2>$null
    $code = $LASTEXITCODE
    $line = ($raw | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($line)) { return (& $failed ('helper-empty-exit-' + $code)) }
    $j = $line | ConvertFrom-Json
    $checks = @()
    foreach ($c in @($j.checks)) {
      if ($null -eq $c) { continue }
      $checks += [pscustomobject]@{
        key = [string]$c.key; expected = [string]$c.expected; live = [string]$c.live
        mode = [string]$c.mode; ok = [bool]$c.ok
      }
    }
    $mismatches = @()
    foreach ($m in @($j.mismatches)) {
      if ($null -eq $m) { continue }
      $mismatches += [pscustomobject]@{
        key = [string]$m.key; expected = [string]$m.expected; live = [string]$m.live
        mode = [string]$m.mode; ok = [bool]$m.ok
      }
    }
    return [pscustomobject]@{
      Ok = ($j.ok -eq $true)
      Error = $(if ($null -ne $j.error) { [string]$j.error } else { '' })
      HotKeys = @($j.hotKeys | ForEach-Object { [string]$_ })
      Checks = $checks
      Mismatches = $mismatches
      CheckedKeys = [int]$j.checkedKeys
      Revision = [int]$j.revision
    }
  } catch {
    return (& $failed 'helper-error')
  } finally {
    if ($inputFile -and (Test-Path -LiteralPath $inputFile)) { Remove-Item -LiteralPath $inputFile -Force -ErrorAction SilentlyContinue }
    $OutputEncoding = $oldEncoding
  }
}

function Get-RuntimeSwitchDefaults {
  param([string]$ManifestPath = '')
  $values = [ordered]@{}
  foreach ($k in $script:RuntimeSwitchKeys) { $values[$k] = [string]$script:RuntimeSwitchBuiltinDefaults[$k] }
  $path = $ManifestPath
  if ([string]::IsNullOrWhiteSpace($path)) { $path = Join-Path $script:RuntimeSwitchHelperDir 'runtime-switches.json' }
  $source = 'builtin-fallback'
  if (Test-Path $path) {
    try {
      $j = Get-Content -Path $path -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($k in $script:RuntimeSwitchKeys) {
        $prop = $null
        if ($null -ne $j -and $null -ne $j.switches) { $prop = $j.switches.PSObject.Properties[$k] }
        if ($null -ne $prop -and -not [string]::IsNullOrWhiteSpace([string]$prop.Value)) { $values[$k] = [string]$prop.Value }
      }
      $source = $path
    } catch { }
  }
  return [pscustomobject]@{ Values = $values; Source = $source; Path = $path }
}

function Get-RuntimeSwitchManifestPath {
  param([string]$ManifestPath = '')
  if (-not [string]::IsNullOrWhiteSpace($ManifestPath)) { return $ManifestPath }
  return (Join-Path $script:RuntimeSwitchHelperDir 'runtime-switches.json')
}

# ---------------------------------------------------------------------------
# 解析（.env.local 值 > 固化默认值）
# ---------------------------------------------------------------------------
function Resolve-RuntimeSwitches {
  param(
    [string]$DemoEnvPath = '',
    [string]$MainEnvPath = '',
    [string]$ManifestPath = '',
    [string]$NodeExe = '',
    [string]$OverrideFile = ''
  )
  $defaults = Get-RuntimeSwitchDefaults -ManifestPath $ManifestPath
  $demoMap = @{}
  $mainMap = @{}
  if (-not [string]::IsNullOrWhiteSpace($DemoEnvPath)) { $demoMap = Read-RtDotEnvMap -Path $DemoEnvPath }
  if (-not [string]::IsNullOrWhiteSpace($MainEnvPath)) { $mainMap = Read-RtDotEnvMap -Path $MainEnvPath }

  $switches = [ordered]@{}
  $sources = [ordered]@{}
  foreach ($k in $script:RuntimeSwitchKeys) {
    $v = ''
    $src = 'MISSING'
    if ($demoMap.ContainsKey($k) -and -not [string]::IsNullOrWhiteSpace([string]$demoMap[$k])) {
      $v = [string]$demoMap[$k]; $src = 'deployment-env.local'
    } elseif ($mainMap.ContainsKey($k) -and -not [string]::IsNullOrWhiteSpace([string]$mainMap[$k])) {
      $v = [string]$mainMap[$k]; $src = 'main-env.local'
    } elseif (-not [string]::IsNullOrWhiteSpace([string]$defaults.Values[$k])) {
      $v = [string]$defaults.Values[$k]; $src = 'manifest-default'
    }
    $switches[$k] = $v
    $sources[$k] = $src
  }

  $missing = @()
  foreach ($k in $script:RuntimeSwitchKeys) {
    if ([string]::IsNullOrWhiteSpace([string]$switches[$k])) { $missing += $k }
  }

  # 指纹（只对清单内全部开关值做 SHA256，用于审计/对账，不含密钥）
  $pairs = @()
  foreach ($k in $script:RuntimeSwitchKeys) { $pairs += ($k + '=' + [string]$switches[$k]) }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hash = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes(($pairs -join "`n")))
    $fingerprint = (($hash | ForEach-Object { $_.ToString('x2') }) -join '')
  } finally { $sha.Dispose() }

  # H1：读取 DST 的热改 override 摘要（仅当文件存在才调用 helper；不存在时 noOverride，既有行为不变）。
  $overrides = Get-RtActiveOverrides -DemoEnvPath $DemoEnvPath -DemoEnvMap $demoMap -NodeExe $NodeExe -OverrideFile $OverrideFile

  return [pscustomobject]@{
    Switches       = $switches
    Sources        = $sources
    Missing        = $missing
    Fingerprint    = $fingerprint
    DemoEnvPath    = $DemoEnvPath
    MainEnvPath    = $MainEnvPath
    ManifestPath   = $defaults.Path
    ManifestSource = $defaults.Source
    ResolvedAt     = (Get-RtNowStamp)
    Overrides      = $overrides
    OverrideFile   = [string]$overrides.OverrideFile
  }
}

function Format-RuntimeSwitchSummary {
  param($Resolution)
  $parts = @()
  foreach ($k in $script:RuntimeSwitchKeys) { $parts += ($k + '=' + [string]$Resolution.Switches[$k]) }
  return ($parts -join ' ')
}

function Set-RuntimeSwitchProcessEnv {
  <# 把清单内全部开关显式写进当前进程 env（子进程 Start-Process 继承）——0 值也写，覆盖父 shell 残留。 #>
  param($Resolution)
  $n = 0
  foreach ($k in $Resolution.Switches.Keys) {
    [Environment]::SetEnvironmentVariable($k, [string]$Resolution.Switches[$k], 'Process')
    $n++
  }
  return $n
}

function Write-RuntimeSwitchResolvedFile {
  <# 写非密钥解析结果（验收/对账用）。失败只返回空串，不抛。 #>
  param($Resolution, [string]$Path = '')
  if ([string]::IsNullOrWhiteSpace($Path)) { $Path = 'C:\todaycap\logs\runtime-switches.resolved.json' }
  try {
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $ov = $Resolution.Overrides
    if ($null -eq $ov -and $Resolution -and $Resolution.DemoEnvPath) {
      $ov = Get-RtActiveOverrides -DemoEnvPath ([string]$Resolution.DemoEnvPath)
    }
    if ($null -eq $ov) {
      $ov = [pscustomobject]@{ Ok = $true; Exists = $false; Corrupt = $false; OverrideFile = ''; Revision = 0; UpdatedAt = $null; Overrides = @(); HotKeys = @(); Error = '' }
    }
    $ovActive = @()
    foreach ($o in @($ov.Overrides)) {
      if ($null -eq $o) { continue }
      $ovActive += [ordered]@{ key = [string]$o.key; value = [string]$o.value }
    }
    $overrideBlock = [ordered]@{
      sourcePath = [string]$ov.OverrideFile
      exists     = [bool]$ov.Exists
      corrupt    = [bool]$ov.Corrupt
      ok         = [bool]$ov.Ok
      revision   = [int]$ov.Revision
      updatedAt  = $ov.UpdatedAt
      error      = [string]$ov.Error
      summary    = (Format-RuntimeOverrideSummary -Overrides $ov)
      active     = $ovActive
      hotKeys    = @($ov.HotKeys)
      note       = 'H1: 管理台热改 override（STORE_DATA_DIR/admin-runtime-overrides.json）；boot 时由 runtimeOverrides.js 应用到 process.env。重启后校验：active 键按 override 值（hot-override）比对，其余键按 switches 部署值（deploy-env）比对。'
    }
    $obj = [ordered]@{
      meta = [ordered]@{
        writtenAt      = (Get-RtNowStamp)
        writtenBy      = 'scripts/ops/runtime-switches.ps1'
        note           = 'D-P0 运行态开关固化解析结果（仅开关值，不含密钥）'
        demoEnvPath    = $Resolution.DemoEnvPath
        mainEnvPath    = $Resolution.MainEnvPath
        manifestPath   = $Resolution.ManifestPath
        manifestSource = $Resolution.ManifestSource
        precedence     = @('deployment-env.local', 'main-env.local', 'manifest-default')
        fingerprint    = $Resolution.Fingerprint
        overrideSummary = (Format-RuntimeOverrideSummary -Overrides $ov)
      }
      switches = $Resolution.Switches
      sources  = $Resolution.Sources
      overrides = $overrideBlock
    }
    $obj | ConvertTo-Json -Depth 6 | Set-Content -Path $Path -Encoding UTF8
    return $Path
  } catch {
    return ''
  }
}

# ---------------------------------------------------------------------------
# 启动后校验
# ---------------------------------------------------------------------------
function Get-RtUrlStatusCode {
  <# 返回 HTTP 状态码；连不上返回 0。不抛。 #>
  param([string]$Url)
  try {
    $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 8
    return [int]$r.StatusCode
  } catch {
    try {
      $resp = $_.Exception.Response
      if ($null -ne $resp) { return [int]$resp.StatusCode }
      return 0
    } catch { return 0 }
  }
}

function Get-LatestServerOutLog {
  <# 找最近一份 3803 启动日志（新→旧）：优先 -PreferPath，其次 watchdog 的 logs 目录。 #>
  param([string]$PreferPath = '', [string]$BetaWatchLogDir = 'C:\todaycap\beta-watch\logs')
  $cands = @()
  try {
    if (-not [string]::IsNullOrWhiteSpace($PreferPath) -and (Test-Path $PreferPath)) { $cands += (Get-Item $PreferPath) }
    if (Test-Path $BetaWatchLogDir) {
      $cands += @(Get-ChildItem -Path $BetaWatchLogDir -Filter 'server-3803.*.out.log' -File -ErrorAction SilentlyContinue)
    }
  } catch { }
  if ($cands.Count -eq 0) { return '' }
  return [string]($cands | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}

function Get-RtProcessSwitchEnv {
  <# 用只读 PEB 读工具读指定进程的清单内开关值（不落盘、不输出其它键）。 #>
  param([int]$PidValue, [string]$PythonExe = '', [string[]]$Keys = $null)
  # 默认只读唯一清单 66 键（既有行为）；H1 有 active override 时额外读取 override-only 键（如 TOMORROW_HABITS）。
  $keyList = @($script:RuntimeSwitchKeys)
  if ($null -ne $Keys -and $Keys.Count -gt 0) { $keyList = @($Keys) }
  $reader = Join-Path $script:RuntimeSwitchHelperDir 'read-process-env.py'
  if (-not (Test-Path $reader)) { return [pscustomobject]@{ Ok = $false; Reason = 'reader-missing'; Values = @{} } }

  $py = $PythonExe
  if ([string]::IsNullOrWhiteSpace($py)) {
    foreach ($cand in @('python', 'python3', 'py')) {
      $cmd = Get-Command $cand -ErrorAction SilentlyContinue
      if ($null -ne $cmd -and $cmd.Source -and (Test-Path $cmd.Source)) { $py = $cmd.Source; break }
    }
  }
  if ([string]::IsNullOrWhiteSpace($py) -or -not (Test-Path $py)) {
    foreach ($cand in @(
        'C:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe',
        'C:\Users\Administrator\AppData\Local\Programs\Python\Python312\python.exe',
        'C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe'
      )) {
      if (Test-Path $cand) { $py = $cand; break }
    }
  }
  if ([string]::IsNullOrWhiteSpace($py) -or -not (Test-Path $py)) {
    return [pscustomobject]@{ Ok = $false; Reason = 'python-missing'; Values = @{} }
  }

  $keysArg = ($keyList -join ',')
  try {
    $raw = & $py $reader --pid $PidValue --keys $keysArg 2>$null
    $code = $LASTEXITCODE
    if ($code -ne 0) { return [pscustomobject]@{ Ok = $false; Reason = ('reader-exit-' + $code); Values = @{} } }
    $text = ($raw | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($text)) { return [pscustomobject]@{ Ok = $false; Reason = 'reader-empty'; Values = @{} } }
    $j = $text | ConvertFrom-Json
    $values = @{}
    foreach ($k in $keyList) {
      $prop = $j.keys.PSObject.Properties[$k]
      if ($null -ne $prop) { $values[$k] = [string]$prop.Value }
    }
    $missing = @()
    foreach ($k in $keyList) { if (-not $values.ContainsKey($k)) { $missing += $k } }
    return [pscustomobject]@{ Ok = $true; Reason = ''; Values = $values; Missing = $missing }
  } catch {
    return [pscustomobject]@{ Ok = $false; Reason = ('reader-error: ' + $_.Exception.Message); Values = @{} }
  }
}

function Get-RtReleaseBanner {
  <# 从启动日志里取最后一行 [tomorrow-release] JSON；取不到返回 $null。 #>
  param([string]$StartupLogPath)
  if ([string]::IsNullOrWhiteSpace($StartupLogPath) -or -not (Test-Path $StartupLogPath)) { return $null }
  try {
    # 整文件读取（不再只 Tail 800）：view-out.log 持续追加，运行几分钟后启动 banner 行会落出尾部窗口 → 假 FAIL。
    # 部署入口每次重启会截断 view-out.log（Start-Process -RedirectStandardOutput），文件上限≈单次运行时长，整读可接受。
    $lines = @(Get-Content -Path $StartupLogPath -Encoding UTF8 -ErrorAction SilentlyContinue)
    $marker = '[tomorrow-release] '
    $line = $null
    for ($i = $lines.Count - 1; $i -ge 0; $i--) {
      if ($lines[$i] -and $lines[$i].Contains($marker)) { $line = $lines[$i]; break }
    }
    if ($null -eq $line) { return $null }
    $jsonText = $line.Substring($line.IndexOf($marker) + $marker.Length).Trim()
    return ($jsonText | ConvertFrom-Json)
  } catch { return $null }
}

function Test-RuntimeSwitchesEffective {
  <#
    启动后校验关键开关是否真的生效。检查项：
      1) /api/health = 200
      2) TCK_CARD 生效（开 = /tck/today 不是 404；关 = 必须 404）
      3) QA_CARD_V2 生效（开 = /asks 不是 404；关 = 必须 404）
      4) release banner 的 MANAGE_BYPASS 与清单一致
      5) 四块轮询启动日志行与清单一致（TCK 预生成 / 早晚简报 / 例程驱动 / 租约回收）
      6) 进程真实 env（PEB 只读）清单内全部键与清单逐键一致（读不到时记 SKIP，不算失败）
    返回 Ok/Checks；同时追加写 VerifyReportPath（不含密钥）。
  #>
  param(
    $Resolution,
    [int]$ListenPort = 3803,
    [int]$ServerPid = 0,
    [string]$StartupLogPath = '',
    [string]$ReportPath = '',
    [string]$LogFile = '',
    [string]$PythonExe = '',
    [string]$NodeExe = '',
    [string]$OverrideFile = '',
    [switch]$NoProcessEnvCheck,
    [switch]$Quiet
  )
  $checks = New-Object System.Collections.ArrayList
  $add = {
    param([string]$Name, [string]$Status, [string]$Detail)
    $null = $checks.Add([pscustomobject]@{ Name = $Name; Status = $Status; Detail = $Detail })
  }

  $sw = $Resolution.Switches
  $expectOn = {
    param([string]$Key) return ([string]$sw[$Key] -eq '1')
  }
  # H1：读取 DST 的热改 override（优先用 Resolve 已附带的；显式 -OverrideFile 时重读）。
  # 文件不存在 = 无 override（不调用 helper，既有校验路径不变）；存在但损坏/不可读 → 后续 process-env FAIL（fail-closed）。
  $ov = $Resolution.Overrides
  if (-not [string]::IsNullOrWhiteSpace($OverrideFile) -or $null -eq $ov) {
    $ov = Get-RtActiveOverrides -DemoEnvPath ([string]$Resolution.DemoEnvPath) -NodeExe $NodeExe -OverrideFile $OverrideFile
  }

  # 1) health
  $healthUrl = ('http://127.0.0.1:' + $ListenPort + '/api/health')
  $healthCode = Get-RtUrlStatusCode -Url $healthUrl
  if ($healthCode -eq 200) { & $add 'health' 'PASS' ('/api/health = 200') }
  else { & $add 'health' 'FAIL' ('/api/health = ' + $healthCode + '（期望 200）') }

  # 2) TCK_CARD：路由先判开关，关态 404 tck.disabled、开态进入鉴权（无会话 401）
  $tckCode = Get-RtUrlStatusCode -Url ('http://127.0.0.1:' + $ListenPort + '/api/tomorrow/tck/today')
  if (& $expectOn 'TCK_CARD') {
    if ($tckCode -eq 404) { & $add 'TCK_CARD' 'FAIL' ('/tck/today = 404（期望开：非 404）') }
    elseif ($tckCode -eq 0) { & $add 'TCK_CARD' 'FAIL' '/tck/today 连不上' }
    elseif ($tckCode -ge 500) { & $add 'TCK_CARD' 'FAIL' ('/tck/today = ' + $tckCode + '（5xx）') }
    else { & $add 'TCK_CARD' 'PASS' ('/tck/today = ' + $tckCode + '（开）') }
  } else {
    if ($tckCode -eq 404) { & $add 'TCK_CARD' 'PASS' '/tck/today = 404（关）' }
    elseif ($tckCode -eq 0) { & $add 'TCK_CARD' 'FAIL' '/tck/today 连不上' }
    else { & $add 'TCK_CARD' 'FAIL' ('/tck/today = ' + $tckCode + '（期望关=404）') }
  }

  # 3) QA_CARD_V2
  $qaCode = Get-RtUrlStatusCode -Url ('http://127.0.0.1:' + $ListenPort + '/api/tomorrow/asks?conversationId=switch-verify')
  if (& $expectOn 'QA_CARD_V2') {
    if ($qaCode -eq 404) { & $add 'QA_CARD_V2' 'FAIL' ('/asks = 404（期望开：非 404）') }
    elseif ($qaCode -eq 0) { & $add 'QA_CARD_V2' 'FAIL' '/asks 连不上' }
    elseif ($qaCode -ge 500) { & $add 'QA_CARD_V2' 'FAIL' ('/asks = ' + $qaCode + '（5xx）') }
    else { & $add 'QA_CARD_V2' 'PASS' ('/asks = ' + $qaCode + '（开）') }
  } else {
    if ($qaCode -eq 404) { & $add 'QA_CARD_V2' 'PASS' '/asks = 404（关）' }
    elseif ($qaCode -eq 0) { & $add 'QA_CARD_V2' 'FAIL' '/asks 连不上' }
    else { & $add 'QA_CARD_V2' 'FAIL' ('/asks = ' + $qaCode + '（期望关=404）') }
  }

  # 4) 启动日志：release banner 的 MANAGE_BYPASS + 四块轮询启用行
  $effectiveLog = $StartupLogPath
  if (-not [string]::IsNullOrWhiteSpace($effectiveLog) -and -not (Test-Path $effectiveLog)) { $effectiveLog = '' }
  if ([string]::IsNullOrWhiteSpace($effectiveLog)) {
    & $add 'startup-log' 'SKIP' '未提供启动日志，跳过日志类检查'
  } else {
    $banner = Get-RtReleaseBanner -StartupLogPath $effectiveLog
    if ($null -eq $banner) {
      & $add 'release-banner' 'SKIP' ('日志未见 [tomorrow-release] 行：' + $effectiveLog)
    } else {
      $manageExpected = (& $expectOn 'MANAGE_BYPASS')
      $manageActual = [bool]$banner.flags.MANAGE_BYPASS
      if ($manageActual -eq $manageExpected) {
        & $add 'MANAGE_BYPASS' 'PASS' ('release banner MANAGE_BYPASS=' + $manageActual)
      } else {
        & $add 'MANAGE_BYPASS' 'FAIL' ('release banner MANAGE_BYPASS=' + $manageActual + '（清单=' + $sw['MANAGE_BYPASS'] + '）')
      }
    }

    $logLines = @()
    # 整文件读取（同上：Tail 800 会在日志行数增长后漏掉启动行，造成「开关没生效」的假 FAIL）
    try { $logLines = @(Get-Content -Path $effectiveLog -Encoding UTF8 -ErrorAction SilentlyContinue) } catch { }
    $hasLine = {
      param([string]$Needle)
      foreach ($l in $logLines) { if ($l -and $l.Contains($Needle)) { return $true } }
      return $false
    }

    $pregenExpected = ((& $expectOn 'TCK_CARD') -and (& $expectOn 'TCK_PREGEN'))
    $pregenActual = (& $hasLine 'TCK 今日卡预生成已启用')
    if ($pregenActual -eq $pregenExpected) {
      & $add 'TCK_PREGEN' 'PASS' ('预生成启动行=' + $pregenActual + '（清单 TCK_CARD=' + $sw['TCK_CARD'] + '/TCK_PREGEN=' + $sw['TCK_PREGEN'] + '）')
    } else {
      & $add 'TCK_PREGEN' 'FAIL' ('预生成启动行=' + $pregenActual + '（期望 ' + $pregenExpected + '）')
    }

    $routinesExpected = ((& $expectOn 'MANAGE_BYPASS') -or (& $expectOn 'ROUTINES_TICK'))
    $routinesActual = (& $hasLine '例程驱动已启用')
    if ($routinesActual -eq $routinesExpected) {
      & $add 'ROUTINES_TICK' 'PASS' ('例程驱动启动行=' + $routinesActual)
    } else {
      & $add 'ROUTINES_TICK' 'FAIL' ('例程驱动启动行=' + $routinesActual + '（期望 ' + $routinesExpected + '）')
    }

    $reaperExpected = ((& $expectOn 'MANAGE_BYPASS') -or (& $expectOn 'TASK_REAPER_TICK'))
    $reaperActual = (& $hasLine '任务租约回收已启用')
    if ($reaperActual -eq $reaperExpected) {
      & $add 'TASK_REAPER_TICK' 'PASS' ('租约回收启动行=' + $reaperActual)
    } else {
      & $add 'TASK_REAPER_TICK' 'FAIL' ('租约回收启动行=' + $reaperActual + '（期望 ' + $reaperExpected + '）')
    }

    # 2026-12-10 稳定性线：BRIEF_JOBS 门控改为「!== '0' 即开」（=0 才关，MANAGE_BYPASS=1 仍兼容）
    # 2026-12-13 整体修复：BRIEF_JOBS 不在受管清单（代码默认开、部署 .env.local 显式 1），
    #   期望值取值顺序改成「清单若有 → 用清单；否则进程 env；最终默认开」，避免校验结果被调用者 shell 的残留 env 左右
    #   （此前 C:\todaycap 的 ps1 副本长期未与主仓同步，还按旧的「MANAGE_BYPASS 联动」判断 → 每次启动误报 brief-jobs FAIL）。
    $briefRaw = $null
    if ($Resolution -and $Resolution.Switches -and $Resolution.Switches.Contains('BRIEF_JOBS')) { $briefRaw = $Resolution.Switches['BRIEF_JOBS'] }
    elseif ($env:BRIEF_JOBS -ne $null -and $env:BRIEF_JOBS -ne '') { $briefRaw = $env:BRIEF_JOBS }
    $briefExpected = ($briefRaw -ne '0') -or ((& $expectOn 'MANAGE_BYPASS') -eq 'True')
    $briefActual = (& $hasLine '早晚简报调度已启用')
    if ($briefActual -eq $briefExpected) {
      & $add 'brief-jobs' 'PASS' ('早晚简报启动行=' + $briefActual + '（MANAGE_BYPASS 联动）')
    } else {
      & $add 'brief-jobs' 'FAIL' ('早晚简报启动行=' + $briefActual + '（期望 ' + $briefExpected + '）')
    }
  }

  # 5) 进程真实 env（最硬证据；读不到记 SKIP，不算失败）
  if ($NoProcessEnvCheck) {
    & $add 'process-env' 'SKIP' '已用 -NoProcessEnvCheck 跳过'
  } elseif ($ServerPid -le 0) {
    & $add 'process-env' 'SKIP' '未提供进程 PID'
  } elseif ($null -ne $ov -and $ov.Ok -eq $false) {
    & $add 'process-env' 'FAIL' ('热改 override 状态不可用（' + [string]$ov.Error + '；文件=' + [string]$ov.OverrideFile + '）：拒绝用未知 override 状态做逐键校验（fail-closed）')
  } else {
    $overrideKeys = @()
    $hotOverrides = @()
    if ($null -ne $ov -and $ov.Exists -and $ov.Overrides) {
      foreach ($o in @($ov.Overrides)) { $overrideKeys += [string]$o.key; $hotOverrides += ([string]$o.key + '=' + [string]$o.value) }
    }
    $keysToRead = @($script:RuntimeSwitchKeys)
    foreach ($okKey in $overrideKeys) { if ($keysToRead -notcontains $okKey) { $keysToRead += $okKey } }
    $live = Get-RtProcessSwitchEnv -PidValue $ServerPid -PythonExe $PythonExe -Keys $keysToRead
    if (-not $live.Ok) {
      & $add 'process-env' 'SKIP' ('进程 env 读取不可用（' + $live.Reason + '）；依赖注入机制 + 日志/接口检查')
    } elseif ($overrideKeys.Count -eq 0) {
      # 无 active override：保持既有 66 键逐键校验逐字不变（deploy-env）。
      $mismatch = @()
      foreach ($k in $script:RuntimeSwitchKeys) {
        $lv = ''
        if ($live.Values.ContainsKey($k)) { $lv = [string]$live.Values[$k] }
        if ($lv -ne [string]$sw[$k]) { $mismatch += ($k + ' live=' + $lv + ' expect=' + $sw[$k]) }
      }
      if ($mismatch.Count -eq 0) {
        & $add 'process-env' 'PASS' ('进程 env ' + $script:RuntimeSwitchKeys.Count + ' 键逐键一致（pid=' + $ServerPid + '）')
      } else {
        & $add 'process-env' 'FAIL' ('进程 env 不一致：' + ($mismatch -join '；'))
      }
    } else {
      # 有 active override：override 键按 live==override（hot-override）比对；其余键仍按部署值（deploy-env）。
      $verdict = Invoke-RtOverrideVerify -NodeExe $NodeExe -OverrideFile ([string]$ov.OverrideFile) -Expected $sw -Live $live.Values
      if ($verdict.Ok -ne $true) {
        if (-not [string]::IsNullOrWhiteSpace([string]$verdict.Error)) {
          & $add 'process-env' 'FAIL' ('hot-override 核对失败（' + [string]$verdict.Error + '；文件=' + [string]$ov.OverrideFile + '）：拒绝放行')
        } else {
          $mismatch = @()
          foreach ($m in @($verdict.Mismatches)) {
            $mismatch += ([string]$m.key + ' live=' + [string]$m.live + ' expect=' + [string]$m.expected + ' (' + [string]$m.mode + ')')
          }
          & $add 'process-env' 'FAIL' ('进程 env 不一致：' + ($mismatch -join '；'))
        }
      } else {
        $passDetail = '进程 env ' + [string]$verdict.CheckedKeys + ' 键逐键一致（pid=' + $ServerPid + '；hot-override ' + $hotOverrides.Count + ' 条 [' + ($hotOverrides -join ', ') + '] @rev=' + [string]$ov.Revision + '；其余键按部署值 deploy-env）'
        & $add 'process-env' 'PASS' $passDetail
      }
    }
  }

  $failCount = 0
  foreach ($c in $checks) { if ($c.Status -eq 'FAIL') { $failCount++ } }
  $overall = ($failCount -eq 0)

  # 输出 + 落盘（不含密钥）
  $lines = @()
  $lines += ('[runtime-switches][verify] ' + (Get-RtNowStamp) + ' pid=' + $ServerPid + ' port=' + $ListenPort + ' overall=' + $(if ($overall) { 'PASS' } else { 'FAIL' }) + ' expected=[ ' + (Format-RuntimeSwitchSummary -Resolution $Resolution) + ' ]')
  if ($null -ne $ov -and ($ov.Exists -or $ov.Ok -eq $false)) {
    $lines += ('  hot-override: file=' + [string]$ov.OverrideFile + ' ' + (Format-RuntimeOverrideSummary -Overrides $ov) + '（active override 键按 override 值校验，不按部署值）')
  }
  foreach ($c in $checks) {
    $lines += ('  ' + $c.Status.PadRight(4) + ' ' + $c.Name.PadRight(18) + ' ' + $c.Detail)
  }
  foreach ($l in $lines) { Write-RtLine -Text $l -LogFile $LogFile -Quiet:$Quiet }

  $report = $ReportPath
  if ([string]::IsNullOrWhiteSpace($report)) { $report = 'C:\todaycap\logs\runtime-switches.verify.log' }
  try {
    $dir = Split-Path -Parent $report
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    Add-Content -Path $report -Value ($lines -join [Environment]::NewLine) -Encoding UTF8
  } catch { }

  return [pscustomobject]@{
    Ok         = $overall
    Checks     = $checks
    FailCount  = $failCount
    ReportPath = $report
    Expected   = (Format-RuntimeSwitchSummary -Resolution $Resolution)
    StartupLog = $effectiveLog
    Overrides  = $ov
    OverrideSummary = (Format-RuntimeOverrideSummary -Overrides $ov)
  }
}

# ---------------------------------------------------------------------------
# 命令行入口（仅在直接执行时跑；被 dot-source 时只提供函数）
# ---------------------------------------------------------------------------
if ($MyInvocation.InvocationName -ne '.') {
  $resolved = Resolve-RuntimeSwitches -DemoEnvPath $RtDemoEnvPath -MainEnvPath $RtMainEnvPath -ManifestPath $RtManifestPath -NodeExe $RtNodeExe -OverrideFile $RtOverrideFile
  if ($resolved.Missing.Count -gt 0) {
    Write-Host ('❌ 运行态开关解析缺键: ' + ($resolved.Missing -join ',')) -ForegroundColor Red
    exit 2
  }
  if (-not $Check) {
    Write-Host '=== 运行态开关固化清单（D-P0）==='
    foreach ($k in $script:RuntimeSwitchKeys) {
      Write-Host ('  ' + $k.PadRight(24) + ' = ' + ([string]$resolved.Switches[$k]).PadRight(4) + '  [' + $resolved.Sources[$k] + ']')
    }
    Write-Host ('  fingerprint = ' + $resolved.Fingerprint)
    Write-Host ('  manifest    = ' + $resolved.ManifestSource)
    Write-Host ('  demoEnv     = ' + $resolved.DemoEnvPath)
    Write-Host ('  mainEnv     = ' + $resolved.MainEnvPath)
    Write-Host ('  overrides   = ' + (Format-RuntimeOverrideSummary -Overrides $resolved.Overrides))
    if ($null -ne $resolved.Overrides -and -not [string]::IsNullOrWhiteSpace([string]$resolved.Overrides.OverrideFile)) {
      Write-Host ('  overrideFile= ' + [string]$resolved.Overrides.OverrideFile)
    }
    exit 0
  }
  if ($Check) {
    $pidValue = $RtProcessId
    if ($pidValue -le 0) {
      try {
        $conn = Get-NetTCPConnection -LocalPort $RtListenPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $conn) { $pidValue = [int]$conn.OwningProcess }
      } catch { }
    }
    $logPath = $RtStartupLogPath
    if ([string]::IsNullOrWhiteSpace($logPath)) { $logPath = Get-LatestServerOutLog -PreferPath 'D:\chatgpt today验证路径\demo-acceptance\view-out.log' }
    $null = Write-RuntimeSwitchResolvedFile -Resolution $resolved -Path $RtResolvedOutPath
    $verify = Test-RuntimeSwitchesEffective -Resolution $resolved -ListenPort $RtListenPort -ServerPid $pidValue -StartupLogPath $logPath -ReportPath $RtVerifyReportPath -PythonExe $RtPythonExe -NodeExe $RtNodeExe -OverrideFile $RtOverrideFile -NoProcessEnvCheck:$RtNoProcessEnvCheck
    if ($verify.Ok) { exit 0 } else { exit 1 }
  }
  exit 0
}
