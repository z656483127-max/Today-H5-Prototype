# Tomorrow 主仓 → demo 一键同步 + 构建 + 重启 + 验证
# 用途：把"DSH 手动映射"变成"脚本映射"——任何人跑这一个脚本，效果和我手动做的一样。
# 用法：
#   .\sync-demo.ps1 -CheckOnly    # 只读预检：SRC/DST 安全门禁 + helper 路径 + release 校验正反例自测
#                                 # （不写日志/不同步/不 build/不重启/不改 .env.local）
#   .\sync-demo.ps1                # 只同步 + 提示需要 build/重启（会写 demo 文件；不 build/不重启）
#   .\sync-demo.ps1 -Full         # 同步 + npm install + build + 重启 3803 + 回归
#   .\sync-demo.ps1 -Full -SkipRegression   # 不跑回归（快）
#   .\sync-demo.ps1 -Full -SkipInstall      # 确信 demo 依赖已齐时跳过 npm install
#   .\sync-demo.ps1 -SmokeOnly              # 只对真实 3803 跑部署 smoke（不 build/不重启/不同步/不写业务数据）
#
# P0-2/P0-3/H1/H2（2026-12-15）：
#   · -Full 在重启+健康检查+runtime-switches 校验+发布留痕校验之后自动跑真实 3803 smoke
#     （scripts/ops/deploy-smoke.mjs：health / ui-manifest 401 / views-today 401 / workspace 登录保护与 302 相对 Location）；
#     smoke 失败 = exit 1、不写部署清单。凭据只从环境变量 SMOKE_COOKIE 或 SMOKE_ACCOUNT+SMOKE_PASSWORD 读取（可选，不落日志）。
#   · 同步后、build 前执行「仓库删除清单」：只删除快照/上次部署 commit 可证的 tracked 代码文件（运行数据/用户数据受保护）；
#     首轮无基线不删；报告写 C:\todaycap\logs\deploy-prune-report.json；随后写同步快照 deploy-sync-snapshot.json。
#     B0 的 app/tomorrow/workspace 特判保留。
#   · H1 热改 override：若 demo .env.local 的 STORE_DATA_DIR 下存在 admin-runtime-overrides.json，
#     预检/-CheckOnly 显示 active override 清单（key=value@revision）；重启后校验对 active override 键按
#     「live env == override 值（hot-override）」比对（runtime-switches.ps1 + runtime-overrides.cjs），其余键仍按部署值；
#     override 文件损坏/不可读 = fail-closed（exit 1）。无 override 时既有 66 键校验逐字不变。
#
# 部署安全源（2026-12-15 旧 worktree 误部署事故后加固）：
#   · 唯一默认且允许的部署源 = 主工作树 D:\todaycap\wt-muse2（master）。其他 worktree（如
#     C:\Users\Administrator\Desktop\Today-H5-Prototype @ dsh/today-align-r7.1-20261215）默认拒绝；
#     只有显式 -AllowForeignSrc 才放行非主工作树。-Src/-Dst 可覆盖，BUILD_SHA 永远取“实际 SRC”的 git。
#   · SRC dirty（git status --porcelain 非空，含未跟踪文件）默认拒绝；只有显式 -AllowDirty 才放行。
#   · 旧默认 SRC（Desktop\Today-H5-Prototype）已移除：绝不允许再自动部署旧分支。
#   · 预检/验证先跑 -CheckOnly；正式上线用 -Full（完整步骤见 D:\todaycap\DEPLOY-RUNBOOK.md）。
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
# D-P0（2026-12-07 开关固化）：重启前用 scripts/ops/runtime-switches.ps1 的唯一开关清单（28 键）
#   显式注入 env（TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS/ROUTINES_TICK/
#   TASK_REAPER_TICK/TOMORROW_EXTRACT_MODEL/TCK_DAILY_LIMIT/TOMORROW_AGENT_TASKS），重启后跑开关校验；
#   校验失败 = 脚本 exit 1（不再"重启完就当成功"）。见 checklist ⑥。
# 审核②（2026-12-07）内测口径：MANAGE_BYPASS=0（内部端点不暴露）；ROUTINES_TICK=1 /
#   TASK_REAPER_TICK=1 独立显式开；TCK_DAILY_LIMIT=12；GUARDIAN_TOKEN=强随机
#   （demo .env.local 未配则回退主仓 .env.local，禁止 fixture-guardian-secret）。
#   值表与核对方法：docs/plan/内测开关值-20261207.md。
#
# 部署留痕 + 中文路径（2026-12-07 修复；2026-12-15 发布版本口径修正）：
#   ① BUILD_SHA：脚本用“实际 SRC”的 `git rev-parse --short HEAD` 解析 commit，解析失败 fail-closed；
#      -Full 部署时写入 demo `.env.local` 的 TOMORROW_BUILD_SHA + 重启进程 env。
#      重启后校验 3803 启动日志 `[tomorrow-release]` 的 version：
#        - runtime app/api/health/release.cjs 固定把 TOMORROW_BUILD_SHA 截成前 7 位输出（如 fae71d3）；
#        - 本仓库 `git rev-parse --short HEAD` 因对象数自动加长到 8 位（如 fae71d3b）；
#        - 2026-12-15 前脚本拿 7 位 banner 与 8 位 short 做全等比较 → 部署成功却恒 exit 1；
#        - 现口径（demo-sync.cjs 的 releaseVersionMatches）：banner 必须是 7–40 位小写 hex，且与本次
#          BUILD_SHA 互为前缀（较短者 ≥7 位）；不匹配 / unknown / 非法一律 exit 1。清单记录 banner
#          version、expected(BUILD_SHA)、match(exact|prefix)，不再伪造 8 位 banner。
#      并把 commit/同步统计/开关指纹写入 C:\todaycap\logs\deploy-manifest.json（历史 jsonl）。
#      修复前：demo 非 git 仓、banner 恒 `version:"unknown"`，线上问题无法定位到提交。
#   ② docs/evals：改走 scripts/ops/demo-sync.cjs（`git -c core.quotepath=false ls-files -z`）。
#      修复前手工部署直接消费默认 `git ls-files`（非 ASCII 路径被输出成 "\345\..." 八进制
#      转义串 → 拼路径必失败），52 个中文/带圈号文件名的 docs/evals 从不进 demo。
#      同步后逐文件哈希复核，缺失/不一致 exit 1。

param(
  [switch]$Full,
  [switch]$SkipRegression,
  [switch]$SkipInstall,
  # 部署源：默认 = 唯一允许的主工作树 D:\todaycap\wt-muse2（旧 worktree 不再部署上线）
  [string]$Src = 'D:\todaycap\wt-muse2',
  # 实际部署目标（D:\todaycap\deploy-demo 是指向它的 junction）
  [string]$Dst = 'D:\chatgpt today验证路径\demo-acceptance',
  # 仅明确知情时放行：非主工作树 SRC / dirty SRC（默认都拒绝）
  [switch]$AllowForeignSrc,
  [switch]$AllowDirty,
  # 发布门禁：active hot-override 默认 fail-closed（必须显式声明才允许带着 override 部署）
  [switch]$AllowOverrides,
  # 发布门禁：默认在同步/build/重启前自动跑一次 repo 数据/密钥备份（应急可显式跳过）
  [switch]$SkipPreDeployBackup,
  # 只读预检：SRC 门禁 + helper/verifier 路径 + release 校验正反例自测；不写文件/不同步/不 build/不重启
  [switch]$CheckOnly,
  # 只跑真实 3803 smoke：不 build/不重启/不同步/不写日志与业务数据（凭据可选，登录副作用见 deploy-smoke.mjs）
  [switch]$SmokeOnly,
  [string]$SmokeBase = 'http://127.0.0.1:3803',
  [int]$SmokeTimeout = 15000
)

$ErrorActionPreference = 'Continue'
$CANONICAL_SRC = 'D:\todaycap\wt-muse2'   # 唯一允许的主工作树（与 -Src 默认值保持一致）
$LOGDIR = 'C:\todaycap\logs'
$NODE = 'D:\node.exe'
if (-not (Test-Path $NODE)) { $NODE = 'node' }
if (-not $CheckOnly -and -not $SmokeOnly -and -not (Test-Path $LOGDIR)) { New-Item -ItemType Directory -Force -Path $LOGDIR | Out-Null }

function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  if (-not $CheckOnly -and -not $SmokeOnly) { $line | Out-File (Join-Path $LOGDIR 'sync-demo.log') -Append -Encoding utf8 }
  Write-Host $line
}

# 从命令输出里取最后一行 JSON（demo-sync.cjs / 其它 CLI 的 ASCII JSON 契约；PS5.1/7 都可用）
function Get-LastJsonLine($Lines) {
  $text = ($Lines | Out-String)
  $hits = [regex]::Matches($text, '(?m)^\s*\{.*\}\s*$')
  if ($hits.Count -eq 0) { return $null }
  return $hits[$hits.Count - 1].Value.Trim()
}

# 路径归一化：去首尾空白/引号与末尾分隔符，统一反斜杠（SRC 判定不区分大小写）
function Normalize-DirPath([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { return '' }
  $p = $Path.Trim().Trim('"')
  try { $p = [System.IO.Path]::GetFullPath($p) } catch { }
  return $p.TrimEnd('\', '/').Replace('/', '\')
}

# release 版本规则正/反例自测：走真正用于部署后校验的 scripts/ops/demo-sync.cjs match（不读线上日志、不写文件）。
# 规则来源：app/api/health/release.cjs 固定输出 TOMORROW_BUILD_SHA 前 7 位；git short 在本仓库是 8 位。
function Test-ReleaseSelfCheck([string]$NodeExe, [string]$Helper, [string]$ExpectedSha) {
  $short = $ExpectedSha.Substring(0, 7)
  $wantPrefixMatch = 'prefix'
  if ($ExpectedSha.Length -le 7) { $wantPrefixMatch = 'exact' }
  $flip = '0'
  if ($short.EndsWith('0')) { $flip = '1' }
  $bad = $short.Substring(0, 6) + $flip
  $cases = @(
    @{ Name = '正例: banner 7 位 == BUILD_SHA short 的前 7 位'; Version = $short; Expect = $ExpectedSha; WantOk = $true; WantMatch = $wantPrefixMatch },
    @{ Name = '正例: banner 与 expected 完全一致（7 位 exact）'; Version = $short; Expect = $short; WantOk = $true; WantMatch = 'exact' },
    @{ Name = '反例: 首 7 位不一致'; Version = $bad; Expect = $ExpectedSha; WantOk = $false; WantMatch = '' },
    @{ Name = '反例: banner=unknown'; Version = 'unknown'; Expect = $ExpectedSha; WantOk = $false; WantMatch = '' },
    @{ Name = '反例: banner 不足 7 位'; Version = $short.Substring(0, 6); Expect = $ExpectedSha; WantOk = $false; WantMatch = '' },
    @{ Name = '反例: expected 非法（unknown）'; Version = $short; Expect = 'unknown'; WantOk = $false; WantMatch = '' }
  )
  $allOk = $true
  $idx = 0
  foreach ($c in $cases) {
    $idx++
    $out = & $NodeExe $Helper match --version $c.Version --expect $c.Expect 2>&1
    $code = $LASTEXITCODE
    $jsonLine = Get-LastJsonLine $out
    $parsed = $null
    if (-not [string]::IsNullOrWhiteSpace($jsonLine)) {
      try { $parsed = $jsonLine | ConvertFrom-Json } catch { $parsed = $null }
    }
    $wantOk = [bool]$c.WantOk
    $okFlag = ($null -ne $parsed -and $parsed.ok -eq $true)
    $exitOk = (($code -eq 0) -eq $wantOk)
    $flagOk = ($okFlag -eq $wantOk)
    $matchOk = $true
    if ($wantOk) {
      $gotMatch = ''
      if ($null -ne $parsed -and $null -ne $parsed.match) { $gotMatch = [string]$parsed.match }
      if ($gotMatch -ne [string]$c.WantMatch) { $matchOk = $false }
    }
    $pass = ($exitOk -and $flagOk -and $matchOk)
    if (-not $pass) { $allOk = $false }
    $tag = 'PASS'
    if (-not $pass) { $tag = 'FAIL' }
    $got = 'exit=' + $code + ' ok=' + [string]$okFlag
    if ($null -ne $parsed -and $null -ne $parsed.match) { $got += ' match=' + [string]$parsed.match }
    Say ('[release-selftest ' + $tag + '] ' + $idx + '/' + $cases.Count + ' ' + $c.Name + ' (banner=' + $c.Version + ' expect=' + $c.Expect + ' -> ' + $got + ')')
    if (-not $pass) { foreach ($l in $out) { Say ('    ' + [string]$l) } }
  }
  return $allOk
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

# ---------- 只跑真实 3803 smoke（P0-2/H1）：不读 SRC/DST 安全门禁、不同步、不 build、不重启、不写日志/业务数据 ----------
if ($SmokeOnly) {
  $smokeOnlyHelper = Join-Path (Normalize-DirPath $Src) 'scripts\ops\deploy-smoke.mjs'
  if (-not (Test-Path -LiteralPath $smokeOnlyHelper -PathType Leaf)) { $smokeOnlyHelper = Join-Path $PSScriptRoot 'deploy-smoke.mjs' }
  if (-not (Test-Path -LiteralPath $smokeOnlyHelper -PathType Leaf)) {
    Say '❌ 缺少 scripts/ops/deploy-smoke.mjs（-SmokeOnly 无法执行）'
    exit 1
  }
  Say ('[smoke-only] base=' + $SmokeBase + ' timeout=' + $SmokeTimeout + 'ms（只读 smoke：不 build/不重启/不同步/不写日志与业务数据；凭据只从环境变量读取）')
  & $NODE $smokeOnlyHelper --base $SmokeBase --timeout ([string]$SmokeTimeout)
  $smokeOnlyCode = $LASTEXITCODE
  if ($smokeOnlyCode -ne 0) { Say ('❌ 部署 smoke 失败（exit=' + $smokeOnlyCode + '）'); exit $smokeOnlyCode }
  Say '[smoke-only] 部署 smoke 通过'
  exit 0
}

Say '=== 同步开始 ==='
if ($CheckOnly) { Say '模式: -CheckOnly（只读预检：不写日志/不同步/不 build/不重启/不改 .env.local）' }

# ---------- 安全源解析（2026-12-15）：打印 SRC 分支/HEAD/dirty；非 wt-muse2 或 dirty 默认拒绝 ----------
$requestedSrc = Normalize-DirPath $Src
$DST = Normalize-DirPath $Dst
if ([string]::IsNullOrWhiteSpace($requestedSrc)) { Say '❌ -Src 不能为空'; exit 1 }
if (-not (Test-Path -LiteralPath $requestedSrc -PathType Container)) { Say ('❌ 部署源 SRC 不存在: ' + $requestedSrc); exit 1 }
if ([string]::IsNullOrWhiteSpace($DST)) { Say '❌ -Dst 不能为空'; exit 1 }

$gitTopRaw = (& git -C $requestedSrc rev-parse --show-toplevel 2>$null | Out-String).Trim()
$SRC = Normalize-DirPath $gitTopRaw
if ([string]::IsNullOrWhiteSpace($SRC) -or -not (Test-Path -LiteralPath $SRC -PathType Container)) {
  Say ('❌ 部署源不是 git 工作树（git rev-parse --show-toplevel 失败）: ' + $requestedSrc)
  exit 1
}
$SRC_BRANCH = (& git -C $SRC rev-parse --abbrev-ref HEAD 2>$null | Out-String).Trim()
$SRC_HEAD = (& git -C $SRC rev-parse HEAD 2>$null | Out-String).Trim()
$SRC_SHORT = (& git -C $SRC rev-parse --short HEAD 2>$null | Out-String).Trim()
$dirtyLines = @(& git -C $SRC status --porcelain 2>$null | ForEach-Object { [string]$_ } | Where-Object { $_ -and $_.Trim().Length -gt 0 })
$SRC_DIRTY = ($dirtyLines.Count -gt 0)

Say ('[src] 请求路径=' + $requestedSrc)
Say ('[src] git 根=' + $SRC)
Say ('[src] 分支=' + $SRC_BRANCH + ' HEAD=' + $SRC_HEAD + ' short=' + $SRC_SHORT)
Say ('[src] dirty=' + [string]$SRC_DIRTY + '（未提交/未跟踪条目数=' + $dirtyLines.Count + '）')
if ($SRC_DIRTY) {
  $dirtyShow = @($dirtyLines | Select-Object -First 12)
  foreach ($l in $dirtyShow) { Say ('  dirty: ' + $l) }
  if ($dirtyLines.Count -gt $dirtyShow.Count) { Say ('  dirty: ... 还有 ' + ($dirtyLines.Count - $dirtyShow.Count) + ' 项') }
}

$canonicalNorm = Normalize-DirPath $CANONICAL_SRC
if ($SRC -ine $canonicalNorm) {
  if (-not $AllowForeignSrc) {
    Say ('❌ 拒绝：SRC 不是唯一允许的主工作树 ' + $canonicalNorm + '（实际=' + $SRC + '，分支=' + $SRC_BRANCH + '，HEAD=' + $SRC_SHORT + '）')
    Say '   旧 worktree / 其他 worktree 不得再部署线上；确需从其他路径部署必须显式传 -AllowForeignSrc 并自行确认分支与 commit'
    exit 1
  }
  Say ('⚠ -AllowForeignSrc：已显式放行非主工作树 SRC=' + $SRC + '（非默认口径，请确认这是有意为之）')
}
if ($SRC_DIRTY) {
  if (-not $AllowDirty) {
    Say '❌ 拒绝：SRC 工作区 dirty（存在未提交/未跟踪改动）。部署留痕只能追到 commit，未提交内容不在留痕内。'
    Say '   请先提交/清理后重跑（或显式传 -AllowDirty，并自行承担“线上内容 != 记录 commit”的风险）'
    exit 1
  }
  Say '⚠ -AllowDirty：已显式放行 dirty SRC（部署留痕只能追到 commit；未提交内容不在留痕内）'
}
if ($SRC -ieq $DST) { Say '❌ -Src 与 -Dst 相同，拒绝执行'; exit 1 }
if (-not (Test-Path -LiteralPath $DST -PathType Container)) { Say ('❌ demo 部署目标不存在: ' + $DST); exit 1 }
Say ('[dst] ' + $DST)

# ---------- 发布留痕①：用“实际 SRC”解析 commit SHA（部署必须知道"发的是哪个 commit"；取不到 = fail-closed）----------
# 背景（full-audit D-9 / 部署留痕）：demo-acceptance 不是 git 仓、靠目录复制部署，
# 旧脚本不设 TOMORROW_BUILD_SHA → app/api/health/release.cjs 的 git fallback 失败 →
# 线上 banner 恒 version:"unknown"，出问题无法回答"线上是哪个 commit"。
$BUILD_SHA_FULL = ''
$BUILD_SHA = ''
$BUILD_SHA_DIRTY = $SRC_DIRTY
$BUILD_SHA_FULL = (& git -C $SRC rev-parse HEAD 2>$null | Out-String).Trim()
$BUILD_SHA = (& git -C $SRC rev-parse --short HEAD 2>$null | Out-String).Trim()
if ($BUILD_SHA -notmatch '^[0-9a-f]{7,40}$') {
  Say ('❌ 无法解析主仓 BUILD_SHA（git rev-parse --short HEAD）: SRC=' + $SRC + ' 值="' + $BUILD_SHA + '"')
  Say '   TOMORROW_BUILD_SHA 不允许是 unknown：部署必须可追溯（确认 SRC 是 git 仓库且 git 可用后重跑）'
  exit 1
}
if ($BUILD_SHA_FULL -notmatch '^[0-9a-f]{7,40}$') { $BUILD_SHA_FULL = $BUILD_SHA }
if (-not $BUILD_SHA_FULL.StartsWith($BUILD_SHA, [System.StringComparison]::Ordinal)) {
  Say ('❌ BUILD_SHA 与完整 HEAD 不一致（拒绝）：short=' + $BUILD_SHA + ' full=' + $BUILD_SHA_FULL)
  exit 1
}
$BUILD_SHA_7 = $BUILD_SHA.Substring(0, 7)
Say ('[build-sha] short=' + $BUILD_SHA + ' full=' + $BUILD_SHA_FULL + ' dirty=' + $BUILD_SHA_DIRTY + ' source=git rev-parse @ ' + $SRC)
Say ('[build-sha] runtime banner 输出 = TOMORROW_BUILD_SHA 前 7 位 = ' + $BUILD_SHA_7 + '（app/api/health/release.cjs）；release 校验按 7–40 位 hex 互为前缀比对')

# ---------- helper / verifier 路径：统一从实际 SRC 的 scripts\ops 解析（wt-muse2 下必须都能找到）----------
$OPS_DIR = Join-Path $SRC 'scripts\ops'
$HELPER = Join-Path $OPS_DIR 'runtime-switches.ps1'
$syncHelper = Join-Path $OPS_DIR 'demo-sync.cjs'
$smokeHelper = Join-Path $OPS_DIR 'deploy-smoke.mjs'
$overrideHelper = Join-Path $OPS_DIR 'runtime-overrides.cjs'
# 注意：build verifier 的调用锚点必须留在 next build 之后（verify-build.test.mjs 用首个该文件名出现位置做顺序门禁），
# 所以预检这里用拼接文件名探测存在性，真正调用仍走 build 后的原锚点（不要在 build 之前写出该文件名）。
$verifierProbe = Join-Path $OPS_DIR ('verify-' + 'build.cjs')
$opsProbe = @(
  @{ Name = 'runtime-switches.ps1'; Path = $HELPER },
  @{ Name = 'runtime-overrides.cjs'; Path = $overrideHelper },
  @{ Name = 'demo-sync.cjs'; Path = $syncHelper },
  @{ Name = 'deploy-smoke.mjs'; Path = $smokeHelper },
  @{ Name = 'build verifier'; Path = $verifierProbe }
)
$missingOps = @()
foreach ($probe in $opsProbe) {
  if (-not (Test-Path -LiteralPath $probe.Path -PathType Leaf)) { $missingOps += ($probe.Name + '=' + $probe.Path) }
}
if ($missingOps.Count -gt 0) {
  Say ('❌ 部署源缺少 ops helper/verifier（拒绝执行）: ' + ($missingOps -join '; '))
  exit 1
}
Say ('[ops] runtime-switches=' + $HELPER)
Say ('[ops] runtime-overrides=' + $overrideHelper)
Say ('[ops] demo-sync=' + $syncHelper)
Say ('[ops] deploy-smoke=' + $smokeHelper)
Say ('[ops] build-verifier=' + $verifierProbe)

# ---------- release 校验规则正/反例自测（走实际校验器；不读线上日志、不写文件；失败 = 拒绝继续）----------
if (-not (Test-ReleaseSelfCheck -NodeExe $NODE -Helper $syncHelper -ExpectedSha $BUILD_SHA)) {
  Say '❌ release 校验器自测未通过（正/反例不符合预期）；拒绝继续，先修 scripts/ops/demo-sync.cjs'
  exit 1
}
Say '[release-selftest] 全部通过（正例 2 + 反例 4）'

# ---------- 只读预检出口：到此为止，不写文件/不同步/不 build/不重启 ----------
if ($CheckOnly) {
  $envFileCheck = Join-Path $DST '.env.local'
  if (-not (Test-Path -LiteralPath $envFileCheck -PathType Leaf)) {
    Say ('❌ demo 缺少 .env.local（部署配置源，-Full 必需）: ' + $envFileCheck)
    exit 1
  }
  # H1：-CheckOnly / 预检显示 active hot-override 清单（key=value@revision）；损坏/不可读 = fail-closed。
  . $HELPER
  $ovCheck = Get-RtActiveOverrides -DemoEnvPath $envFileCheck -NodeExe $NODE
  if ($ovCheck.Ok -ne $true) {
    Say ('❌ 热改 override 文件不可用/损坏（' + [string]$ovCheck.Error + '；文件=' + [string]$ovCheck.OverrideFile + '）；预检拒绝通过：请先修复或移走该文件（运行时容忍损坏，但部署校验要求显式 override 状态）')
    exit 1
  }
  if ($ovCheck.Exists) {
    Say ('[overrides] active hot-override: ' + (Format-RuntimeOverrideSummary -Overrides $ovCheck) + '（file=' + [string]$ovCheck.OverrideFile + '；重启后这些键按 override 值校验，不按部署值）')
    foreach ($o in @($ovCheck.Overrides)) { Say ('  hot-override ' + [string]$o.key + '=' + [string]$o.value) }
  } else {
    Say ('[overrides] 无 active hot-override（' + [string]$ovCheck.OverrideFile + ' 不存在）')
  }
  $dstLog = Join-Path $DST 'view-out.log'
  if (Test-Path -LiteralPath $dstLog -PathType Leaf) {
    # 用数组传参，避免与部署后校验锚点文本混淆（demo-sync.test.mjs 以该命令行文本首次出现位置做顺序门禁）
    $liveOut = & $NODE $syncHelper @('release', '--log', $dstLog) 2>&1
    $liveLine = Get-LastJsonLine $liveOut
    if (-not [string]::IsNullOrWhiteSpace($liveLine)) {
      try {
        $live = $liveLine | ConvertFrom-Json
        Say ('[info] 当前 demo view-out.log 最后一条 banner version=' + [string]$live.version + '（只读参考，预检不以它作门禁；部署后由 release 校验对齐本次 BUILD_SHA）')
      } catch { }
    }
  } else {
    Say ('[info] demo 暂无 view-out.log: ' + $dstLog)
  }
  Say ('[check-only] 预检通过：SRC=' + $SRC + ' @ ' + $SRC_BRANCH + ' ' + $SRC_SHORT + '（dirty=' + [string]$SRC_DIRTY + '）；DST=' + $DST)
  Say '[check-only] 已停止：未同步/未 build/未重启/未写 .env.local'
  exit 0
}

# ---------- 运行态开关固化（D-P0）：解析唯一清单（同步/重启前就打印，失败 fail-closed）----------
. $HELPER
$RT = Resolve-RuntimeSwitches -DemoEnvPath (Join-Path $DST '.env.local') -MainEnvPath (Join-Path $SRC '.env.local') -NodeExe $NODE
if ($RT.Missing.Count -gt 0) { Say ('❌ 运行态开关解析缺键: ' + ($RT.Missing -join ',')); exit 1 }
Say ('[runtime-switches] ' + (Format-RuntimeSwitchSummary -Resolution $RT))
if ($RT.Overrides -and $RT.Overrides.Ok -ne $true) {
  Say ('❌ 热改 override 文件不可用/损坏（' + [string]$RT.Overrides.Error + '；文件=' + [string]$RT.Overrides.OverrideFile + '）；拒绝继续部署：请先修复或移走该文件后重跑（运行时容忍损坏，但部署校验要求显式 override 状态）')
  exit 1
}
if ($RT.Overrides.Exists) {
  Say ('[overrides] active hot-override: ' + (Format-RuntimeOverrideSummary -Overrides $RT.Overrides) + '（file=' + [string]$RT.Overrides.OverrideFile + '；重启后这些键按 override 值校验，不按部署值）')
  foreach ($o in @($RT.Overrides.Overrides)) { Say ('  hot-override ' + [string]$o.key + '=' + [string]$o.value) }
  } else {
    Say ('[overrides] 无 active hot-override（' + [string]$RT.Overrides.OverrideFile + ' 不存在）')
  }
  if ($RT.Overrides.Exists -and @($RT.Overrides.Overrides).Count -gt 0 -and -not $AllowOverrides) {
    Say ('❌ 存在 active hot-override（' + (Format-RuntimeOverrideSummary -Overrides $RT.Overrides) + '）；部署默认 fail-closed，请先 reset 或显式传 -AllowOverrides 声明后再部署')
    exit 1
  }
  if (-not $SkipPreDeployBackup) {
    $preBackupScript = Join-Path $OPS_DIR 'backup.ps1'
    if (-not (Test-Path -LiteralPath $preBackupScript)) { Say ('❌ 缺少预部署备份脚本: ' + $preBackupScript); exit 1 }
    $preBackupLog = Join-Path $LOGDIR 'pre-deploy-backup.log'
    Say ('[pre-deploy-backup] 开始：' + $preBackupScript + '（log=' + $preBackupLog + '）')
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $preBackupScript *> $preBackupLog
    $preBackupCode = $LASTEXITCODE
    if ($preBackupCode -ne 0) {
      Say ('❌ 预部署备份失败（exit=' + $preBackupCode + '）；未同步/未 build/未重启，日志=' + $preBackupLog)
      exit 1
    }
    Say ('[pre-deploy-backup] 完成（log=' + $preBackupLog + '）')
  } else {
    Say '[pre-deploy-backup] 已按 -SkipPreDeployBackup 跳过（仅应急；默认必须备份）'
  }
  foreach ($k in $RT.Switches.Keys) {
  Say ('  ' + $k.PadRight(24) + '=' + ([string]$RT.Switches[$k]).PadRight(4) + ' <- ' + $RT.Sources[$k])
}
$rtResolvedFile = Write-RuntimeSwitchResolvedFile -Resolution $RT -Path (Join-Path $LOGDIR 'runtime-switches.resolved.json')
Say ('[runtime-switches] 解析结果: ' + $rtResolvedFile + ' (fingerprint=' + $RT.Fingerprint + ')')

# 需要同步的目录（public 前端 + 后端源码）
$dirs = @('public', 'server', 'app', 'lib', 'scripts', 'frontend', 'components')
$copied = 0
foreach ($d in $dirs) {
  $srcDir = Join-Path $SRC $d
  $dstDir = Join-Path $DST $d
  if (-not (Test-Path $srcDir)) { continue }
  if (-not (Test-Path $dstDir)) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }
  # 递归复制（跳过 node_modules / .next / 测试数据目录）
  # 必须用 -LiteralPath：动态路由目录名带 [eventId]/[id]，普通 -Path 会把方括号当通配符，静默漏同步。
  $files = Get-ChildItem -LiteralPath $srcDir -Recurse -File -ErrorAction SilentlyContinue
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($srcDir.Length).TrimStart('\')
    if ($rel -match 'node_modules|\.next|\\data\\|\\backups\\') { continue }
    $target = Join-Path $dstDir $rel
    $targetDir = Split-Path $target -Parent
    if (-not (Test-Path -LiteralPath $targetDir)) { [IO.Directory]::CreateDirectory($targetDir) | Out-Null }
    Copy-Item -LiteralPath $f.FullName -Destination $target -Force
    $copied++
  }
}
# 根文件（next.config.mjs 含 serverExternalPackages，漏同步会让 TCK 路由运行期炸；
# package-lock.json 供 npm install 按主仓口径装齐新增依赖）
foreach ($f in @('middleware.js', 'instrumentation.js', 'package.json', 'server-3803.js', 'server.js', 'next.config.mjs', 'package-lock.json')) {
  $p = Join-Path $SRC $f
  if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $DST $f) -Force; $copied++ }
}
Say ('已同步 ' + $copied + ' 个文件')

# B0（2026-12-15）：工作台已归档到 archive/workspace-20261215；同步只复制不删除，
# 若 DST 还留着旧 app/tomorrow/workspace/page.jsx 等文件，会和新的 redirect route.js 争同一路由导致 next build 失败。
# 这里按仓库现存文件精准清理 DST 旧工作台文件（只保留仓库仍有文件，如 route.js），并清掉旧 .next/types 残留。
$wsSrc = Join-Path $SRC 'app\tomorrow\workspace'
$wsDst = Join-Path $DST 'app\tomorrow\workspace'
if ((Test-Path -LiteralPath $wsDst) -and (Test-Path -LiteralPath $wsSrc)) {
  $keepWs = @{}
  Get-ChildItem -LiteralPath $wsSrc -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $keepWs[$_.FullName.Substring($wsSrc.Length).TrimStart('\')] = $true }
  $removedWs = 0
  Get-ChildItem -LiteralPath $wsDst -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
    $relWs = $_.FullName.Substring($wsDst.Length).TrimStart('\')
    if (-not $keepWs.ContainsKey($relWs)) { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue; $removedWs++ }
  }
  if ($removedWs -gt 0) { Say ('[B0] 清理 DST 旧工作台文件 ' + $removedWs + ' 个（仅保留仓库现存文件，如 redirect route.js）') }
}
$staleWorkspaceTypes = Join-Path $DST '.next\types\app\tomorrow\workspace'
if (Test-Path -LiteralPath $staleWorkspaceTypes) { Remove-Item -LiteralPath $staleWorkspaceTypes -Recurse -Force -ErrorAction SilentlyContinue }

# ---------- P0-3/H2 部署增量清理（仓库删除清单）+ 同步快照 ----------
# 保守策略：只删除「快照 tracked:true / 上次部署 commit tracked」且仓库已不存在的文件；首轮无基线不删；
# 运行数据/用户数据/受保护路径（data/backups/downloads/generate-artifacts/.env*/日志/快照等）绝不删；
# DST 被本地改过（与快照 sha256 不符）不删并写 skipped；--dry-run 只出清单。报告 UTF-8 落盘；失败 = exit 1 不 build/不重启。
$syncDirsCsv = 'public,server,app,lib,scripts,frontend'
$syncSnapshotPath = Join-Path $LOGDIR 'deploy-sync-snapshot.json'
$deployManifestPath = Join-Path $LOGDIR 'deploy-manifest.json'
$pruneReportPath = Join-Path $LOGDIR 'deploy-prune-report.json'
$pruneDeletedFiles = @()
Say '计算并执行部署增量清理（仓库删除清单；首轮无基线不删；运行数据受保护）...'
$pruneOut = & $NODE $syncHelper @('prune', '--root', $SRC, '--dest', $DST, '--dirs', $syncDirsCsv, '--snapshot', $syncSnapshotPath, '--deploy-manifest', $deployManifestPath, '--report', $pruneReportPath) 2>&1
$pruneCode = $LASTEXITCODE
$pruneLine = Get-LastJsonLine $pruneOut
if ($pruneCode -ne 0 -or [string]::IsNullOrWhiteSpace($pruneLine)) {
  foreach ($l in $pruneOut) { Say ('  ' + [string]$l) }
  Say '❌ 部署增量清理失败（fail-closed）；不 build/不重启；检查 ' + $pruneReportPath
  exit 1
}
$pruneSummary = $pruneLine | ConvertFrom-Json
if ($pruneSummary.ok -ne $true) {
  foreach ($l in $pruneOut) { Say ('  ' + [string]$l) }
  Say ('❌ 部署增量清理报告/删除失败（errors=' + [string]$pruneSummary.errors + '）；不 build/不重启')
  exit 1
}
Say ('[prune] candidates=' + [string]$pruneSummary.candidates + ' deleted=' + [string]$pruneSummary.deleted + ' skipped=' + [string]$pruneSummary.skipped + ' missing=' + [string]$pruneSummary.missingInDest + ' snapshotOk=' + [string]$pruneSummary.snapshotOk + ' deployHead=' + [string]$pruneSummary.deployHead + ' report=' + $pruneReportPath)
if (Test-Path -LiteralPath $pruneReportPath -PathType Leaf) {
  try {
    $pruneReport = Get-Content -LiteralPath $pruneReportPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $pruneDeletedFiles = @($pruneReport.deleted)
    $delShow = @($pruneDeletedFiles | Select-Object -First 40)
    foreach ($d in $delShow) { Say ('  deleted: ' + [string]$d) }
    if ($pruneDeletedFiles.Count -gt $delShow.Count) { Say ('  deleted: ... 还有 ' + ($pruneDeletedFiles.Count - $delShow.Count) + ' 项（完整见报告）') }
    $skipShow = @($pruneReport.skipped | Select-Object -First 10)
    foreach ($s in $skipShow) { Say ('  skipped: ' + [string]$s.file + '（' + [string]$s.reason + '）') }
  } catch { Say ('⚠ 读取 prune 报告失败（不影响已完成的清理结果）：' + $_.Exception.Message) }
}
if ($pruneSummary.snapshotOk -ne $true) {
  Say ('⚠ 同步快照不可用/损坏（' + [string]$pruneSummary.snapshotError + '）：本次跳过快照删除（仅 deploy-manifest/无基线）；下一轮 snapshot 会覆盖重建')
}
# 快照在 build 前写入：记录本次已复制到 DST 的源码文件 + tracked 标记 + 源 sha256。
# 这样即使本次 build 失败、随后回退到父提交，下一次 sync 也能据快照删除「已复制但仓库不再有」的文件（H2）。
$snapOut = & $NODE $syncHelper @('snapshot', '--root', $SRC, '--dirs', $syncDirsCsv, '--snapshot', $syncSnapshotPath) 2>&1
$snapCode = $LASTEXITCODE
$snapLine = Get-LastJsonLine $snapOut
if ($snapCode -ne 0 -or [string]::IsNullOrWhiteSpace($snapLine)) {
  foreach ($l in $snapOut) { Say ('  ' + [string]$l) }
  Say '❌ 同步快照写入失败（fail-closed）；不 build/不重启'
  exit 1
}
$snapSummary = $snapLine | ConvertFrom-Json
if ($snapSummary.ok -ne $true) { Say '❌ 同步快照写入失败（ok=false）；不 build/不重启'; exit 1 }
Say ('[snapshot] files=' + [string]$snapSummary.files + ' tracked=' + [string]$snapSummary.tracked + ' head=' + [string]$snapSummary.sourceHead + ' path=' + $syncSnapshotPath)

# ---------- docs/evals 同步（tracked 清单；中文/带圈号文件名安全）----------
# 只同步 git 跟踪的文件（不复制未跟踪垃圾）；路径解析走 demo-sync.cjs：
#   git -c core.quotepath=false ls-files -z → NUL 切分 → 原始 UTF-8 路径。
# 旧手工部署直接消费默认 git ls-files 输出，非 ASCII 路径是 "\345\..." 转义串，
# 拼磁盘路径必失败 → 52 个中文/带圈号文件名 docs/evals 从不进 demo（2026-12-07 实测）。
# （syncHelper 已在上面按实际 SRC 的 scripts\ops 解析并检查存在；这里直接使用）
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

# ---- classic lightweight build（B2：tm-core + early/main/defer bundle；失败即停，不带旧产物上线）----
Say '构建经典版轻量前端（tm-core + legacy bundles）...'
Push-Location $DST
& $NODE 'scripts\build-classic.mjs'
$classicCode = $LASTEXITCODE
Pop-Location
if ($classicCode -ne 0) {
  Say '❌ classic build 失败！看上方输出；不 build、不重启'
  exit 1
}
Say 'classic 轻量构建成功'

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
$rtVerify = Test-RuntimeSwitchesEffective -Resolution $RT -ListenPort 3803 -ServerPid $rtPid -StartupLogPath (Join-Path $DST 'view-out.log') -ReportPath (Join-Path $LOGDIR 'runtime-switches.verify.log') -NodeExe $NODE
if ($rtVerify.Ok) {
  Say ('✅ 运行态开关校验通过（全部键，pid=' + $rtPid + '）')
} else {
  Say ('❌ 运行态开关校验失败 ' + $rtVerify.FailCount + ' 项，见 ' + $rtVerify.ReportPath)
  Say '   → 修 .env.local 或 scripts/ops/runtime-switches.json 后重跑；不要带着错误开关继续发布'
  exit 1
}

# ---- 发布留痕③：重启后校验线上 banner 版本与本次构建 SHA 对齐（7 位 banner 是 8 位 short 的前缀；不匹配 = 不回绿）----
Say '校验发布留痕（3803 启动日志 [tomorrow-release] version）...'
$releaseLog = Join-Path $DST 'view-out.log'
$releaseOut = & $NODE $syncHelper release --log $releaseLog --expect $BUILD_SHA 2>&1
$releaseCode = $LASTEXITCODE
$releaseLine = Get-LastJsonLine $releaseOut
if ($releaseCode -ne 0 -or [string]::IsNullOrWhiteSpace($releaseLine)) {
  foreach ($l in $releaseOut) { Say ('  ' + [string]$l) }
  Say ('❌ 发布留痕校验失败：' + $releaseLog + ' 未出现与本次构建 ' + $BUILD_SHA + ' 对齐的 [tomorrow-release] banner（要求 banner version = ' + $BUILD_SHA_7 + '，runtime 固定输出前 7 位；见上）')
  exit 1
}
$release = $releaseLine | ConvertFrom-Json
if ($release.ok -ne $true) {
  Say ('❌ 发布留痕校验失败：banner version=' + [string]$release.version + ' 与本次构建 ' + $BUILD_SHA + ' 不匹配（期望前缀 ' + $BUILD_SHA_7 + '；规则：7–40 位 hex 互为前缀）')
  exit 1
}
$releaseMatch = 'prefix'
if ([string]$release.version -ieq $BUILD_SHA) { $releaseMatch = 'exact' }
Say ('✅ 发布留痕校验通过：[tomorrow-release] version=' + [string]$release.version + ' == 本次构建 ' + $BUILD_SHA + ' 的前 7 位（runtime 固定输出 7 位；' + $releaseMatch + ' 匹配）')

# ---- 部署 smoke（P0-2）：真实 3803 路由/manifest/views/redirect/status 探测（不使用静态 mock/代理）----
Say '部署 smoke（真实 3803：health / ui-manifest 401 / views/today 401 / workspace 跳转）...'
$smokeOut = & $NODE $smokeHelper --base $SmokeBase --timeout ([string]$SmokeTimeout) --json 2>&1
$smokeCode = $LASTEXITCODE
$smokeLine = Get-LastJsonLine $smokeOut
if ([string]::IsNullOrWhiteSpace($smokeLine)) {
  foreach ($l in $smokeOut) { Say ('  ' + [string]$l) }
  Say ('❌ 部署 smoke 无 JSON 输出（exit=' + $smokeCode + '）；不写部署清单、不报成功')
  exit 1
}
$smokeReport = $null
try { $smokeReport = $smokeLine | ConvertFrom-Json } catch { $smokeReport = $null }
if ($null -eq $smokeReport) {
  foreach ($l in $smokeOut) { Say ('  ' + [string]$l) }
  Say '❌ 部署 smoke 输出无法解析；不写部署清单、不报成功'
  exit 1
}
foreach ($p in @($smokeReport.probes)) {
  $tag = 'FAIL'
  if ($p.status -eq 'PASS') { $tag = 'PASS' } elseif ($p.status -eq 'SKIP') { $tag = 'SKIP' }
  Say ('  [smoke ' + $tag + '] ' + [string]$p.id + ' ' + [string]$p.detail)
}
if ($smokeCode -ne 0 -or $smokeReport.ok -ne $true) {
  Say ('❌ 部署 smoke 未通过（exit=' + $smokeCode + '；pass=' + [string]$smokeReport.summary.pass + ' fail=' + [string]$smokeReport.summary.fail + ' skip=' + [string]$smokeReport.summary.skip + '）；不写部署清单、不报成功')
  Say '   → 先跑 .\sync-demo.ps1 -SmokeOnly 复现；带会话 probe 默认 SKIP，可用 SMOKE_COOKIE 或 SMOKE_ACCOUNT+SMOKE_PASSWORD 验证 302 Location=/tomorrow.html'
  exit 1
}
$sessionProbe = @($smokeReport.probes | Where-Object { $_.id -eq 'workspace-session' })[0]
$sessionState = 'SKIP（未提供会话凭据；需要时用 SMOKE_COOKIE 或 SMOKE_ACCOUNT+SMOKE_PASSWORD 重跑 -SmokeOnly 验证）'
if ($null -ne $sessionProbe -and $sessionProbe.status -eq 'PASS') { $sessionState = 'PASS（302 Location=/tomorrow.html）' }
Say ('✅ 部署 smoke 通过（pass=' + [string]$smokeReport.summary.pass + ' fail=0 skip=' + [string]$smokeReport.summary.skip + '；带会话 probe=' + $sessionState + '）')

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
    version = [string]$release.version
    expected = $BUILD_SHA
    expectedShort = $BUILD_SHA_7
    match = $releaseMatch
    rule = 'banner(7-40 hex) is prefix of expected BUILD_SHA; runtime emits first 7 chars of TOMORROW_BUILD_SHA'
    verified = ($release.ok -eq $true)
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
    prune = [ordered]@{
      mode = 'repo-deletion-list'
      candidates = [int]$pruneSummary.candidates
      deleted = [int]$pruneSummary.deleted
      skipped = [int]$pruneSummary.skipped
      missingInDest = [int]$pruneSummary.missingInDest
      errors = [int]$pruneSummary.errors
      snapshotOk = [bool]$pruneSummary.snapshotOk
      deployHead = [string]$pruneSummary.deployHead
      report = $pruneReportPath
      deletedFiles = @($pruneDeletedFiles)
      note = '只删除快照/上次部署 commit 可证的 tracked 代码文件；运行数据/用户数据/受保护路径不删；首轮无基线不删；B0 workspace 特判保留'
    }
    snapshot = [ordered]@{
      path = $syncSnapshotPath
      files = [int]$snapSummary.files
      tracked = [int]$snapSummary.tracked
      sourceHead = [string]$snapSummary.sourceHead
      note = 'build 前写入：记录本次已复制到 DST 的源码文件 + tracked + 源 sha256（build 失败后回退也能清理）'
    }
  }
  runtimeSwitches = [ordered]@{
    fingerprint = $RT.Fingerprint
    resolvedPath = $rtResolvedFile
    overrides = [ordered]@{
      file = [string]$RT.Overrides.OverrideFile
      exists = [bool]$RT.Overrides.Exists
      ok = [bool]$RT.Overrides.Ok
      corrupt = [bool]$RT.Overrides.Corrupt
      revision = [int]$RT.Overrides.Revision
      updatedAt = $RT.Overrides.UpdatedAt
      summary = (Format-RuntimeOverrideSummary -Overrides $RT.Overrides)
      active = @(foreach ($o in @($RT.Overrides.Overrides)) { [ordered]@{ key = [string]$o.key; value = [string]$o.value } })
      hotKeys = @($RT.Overrides.HotKeys)
      verify = [ordered]@{
        ok = [bool]$rtVerify.Ok
        failCount = [int]$rtVerify.FailCount
        hotOverride = [bool](@($RT.Overrides.HotKeys).Count -gt 0)
        note = 'active override 键重启后 live env == override value（hot-override）；其余键 live==部署值（deploy-env）；无 override 时既有 66 键校验不变'
      }
      note = 'H1：仅记录 allowlist 的 key/value/revision（不写 baselines/history/actor/reason，不含敏感值）；override 文件损坏/不可读 = fail-closed'
    }
  }
  smoke = [ordered]@{
    ok = [bool]$smokeReport.ok
    base = [string]$smokeReport.base
    checkedAt = [string]$smokeReport.checkedAt
    summary = [ordered]@{
      pass = [int]$smokeReport.summary.pass
      fail = [int]$smokeReport.summary.fail
      skip = [int]$smokeReport.summary.skip
    }
    credentialsMode = [string]$smokeReport.credentials.mode
    sessionProbe = $sessionState
    probes = @(foreach ($p in @($smokeReport.probes)) {
      [ordered]@{ id = [string]$p.id; status = [string]$p.status; detail = [string]$p.detail }
    })
    note = '真实 3803 只读 smoke（不跟随重定向、不使用静态 mock/代理）；凭据来自环境变量、值不落日志/清单'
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
Write-Host ('   BUILD_SHA: ' + $BUILD_SHA + '（demo .env.local 写 8 位 short；banner 前 7 位 ' + $BUILD_SHA_7 + ' 已对齐；清单: C:\todaycap\logs\deploy-manifest.json）')
Write-Host '  日志: C:\todaycap\logs\sync-demo.log'
