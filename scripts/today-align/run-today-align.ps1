# Today-Align v1 · one-command gate (read-only; no production writes)
# Usage (PowerShell):
#   .\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\after-data -Out docs\evidence\today-align-r7-20261214\a1\after
#   .\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\a1-before-data -Out <dir>          # auto base 3831 if healthy
#   .\scripts\today-align\run-today-align.ps1 -Base http://127.0.0.1:3832 -Data D:\r3tmp\run7\after-data -Out <dir>
# Options (accepts -Name or --name):
#   -Owner beta05 -Data <STORE_DATA_DIR> -Base <url> -Authn <authn.sqlite> -Now <ISO> -Out <dir>
#   -Strict -Trend -TrendFrom <prev.json> -SkipRedProofs -SkipSelfTest -SkipCoverage -WithP5
# Never: writes production view-data/view-authn, calls write endpoints, deletes data, deploys.
# Steps: audit (hybrid data+base when base healthy) -> red-proofs (9 injections) -> audit self tests
#        -> coverage-scan.mjs (if present in branch; P0 agent) -> optional p5 (-WithP5).
# Exit code: 0 only when audit gate=pass AND red-proofs pass AND self tests pass AND coverage (if run) pass.
$ErrorActionPreference = 'Continue'
$opts = @{
  Owner = 'beta05'; Data = $null; Base = $null; Authn = $null; Out = $null; Now = $null;
  EnvSnapshot = $null; EnvPs1 = $null; Root = $null; SkipEnvCheck = $false; CoverageScript = $null;
  Strict = $false; Trend = $false; TrendFrom = $null;
  SkipRedProofs = $false; SkipSelfTest = $false; SkipCoverage = $false; WithP5 = $false;
}
for ($i = 0; $i -lt $args.Count; $i++) {
  $a = [string]$args[$i]
  if ($a -notmatch '^--?(.+)$') { continue }
  $name = $Matches[1].ToLowerInvariant()
  $val = if ($i + 1 -lt $args.Count) { [string]$args[$i + 1] } else { $null }
  switch ($name) {
    'owner' { $opts.Owner = $val; $i++ }
    'data' { $opts.Data = $val; $i++ }
    'base' { $opts.Base = $val; $i++ }
    'authn' { $opts.Authn = $val; $i++ }
    'out' { $opts.Out = $val; $i++ }
    'now' { $opts.Now = $val; $i++ }
    'root' { $opts.Root = $val; $i++ }
    'coveragescript' { $opts.CoverageScript = $val; $i++ }
    'coverage-script' { $opts.CoverageScript = $val; $i++ }
    'env-snapshot' { $opts.EnvSnapshot = $val; $i++ }
    'envsnapshot' { $opts.EnvSnapshot = $val; $i++ }
    'env-ps1' { $opts.EnvPs1 = $val; $i++ }
    'envps1' { $opts.EnvPs1 = $val; $i++ }
    'skip-env-check' { $opts.SkipEnvCheck = $true }
    'skipenvcheck' { $opts.SkipEnvCheck = $true }
    'trendfrom' { $opts.TrendFrom = $val; $i++ }
    'trend-from' { $opts.TrendFrom = $val; $i++ }
    'strict' { $opts.Strict = $true }
    'trend' { $opts.Trend = $true }
    'skipredproofs' { $opts.SkipRedProofs = $true }
    'skip-red-proofs' { $opts.SkipRedProofs = $true }
    'skipselftest' { $opts.SkipSelfTest = $true }
    'skip-self-test' { $opts.SkipSelfTest = $true }
    'skipcoverage' { $opts.SkipCoverage = $true }
    'skip-coverage' { $opts.SkipCoverage = $true }
    'withp5' { $opts.WithP5 = $true }
    default { Write-Host "warn: unknown option -$name (ignored)" }
  }
}

$ErrorActionPreference = 'Continue'
$env:NODE_NO_WARNINGS = '1'
$scriptDir = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $scriptDir '..\..')).Path
Set-Location $repo
$startedAt = (Get-Date).ToUniversalTime().ToString('o')

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Write-Host 'FAIL: node not found in PATH'; exit 2 }
$node = $nodeCmd.Source

# --- resolve data dir (never production; defaults to isolated run7 snapshots only) ---
function First-ExistingDir([string[]]$cands) {
  foreach ($c in $cands) { if ($c -and (Test-Path (Join-Path $c 'app.sqlite'))) { return (Resolve-Path $c).Path } }
  return $null
}
$data = $null
if ($opts.Data) {
  if (-not (Test-Path $opts.Data)) { Write-Host "FAIL: -Data not found: $($opts.Data)"; exit 2 }
  $data = (Resolve-Path $opts.Data).Path
} else {
  $data = First-ExistingDir @('D:\r3tmp\run7\after-data', 'D:\r3tmp\run7\a1-before-data', 'D:\r3tmp\run7\before-data')
}
if (-not $data) { Write-Host 'FAIL: no -Data and no run7 snapshot found (pass -Data <STORE_DATA_DIR>)'; exit 2 }
if ($data -match 'view-data|view-authn|todaycap\\view') { Write-Host "FAIL: refusing to audit production path: $data"; exit 2 }

function Test-Health([string]$u) {
  if (-not $u) { return $false }
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri ($u.TrimEnd('/') + '/api/health') -TimeoutSec 4
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}
$base = $opts.Base
if (-not $base -and $env:TODAY_ALIGN_BASE) { $base = $env:TODAY_ALIGN_BASE }
if (-not $base) {
  $cand = if ($data -match 'before') { 'http://127.0.0.1:3831' } else { 'http://127.0.0.1:3832' }
  if (Test-Health $cand) { $base = $cand; Write-Host "auto base: $base (health ok)" }
  else { Write-Host "warn: no -Base and $cand unhealthy -> data-only audit (brief/insights coverage INCOMPLETE -> gate fail)" }
}
if ($base) {
  $base = $base.TrimEnd('/')
  if (-not (Test-Health $base)) { Write-Host "FAIL: base $base is not healthy (/api/health)"; exit 2 }
}
$authn = $opts.Authn
if ($authn -and -not (Test-Path $authn)) { Write-Host "FAIL: -Authn not found: $authn"; exit 2 }

$out = $opts.Out
if (-not $out) { $out = Join-Path $repo ("docs\evidence\today-align-r7-20261214\a1\run-" + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
if (-not [System.IO.Path]::IsPathRooted($out)) { $out = Join-Path $repo $out }
New-Item -ItemType Directory -Force -Path $out | Out-Null
$out = (Resolve-Path $out).Path

$steps = [ordered]@{}
function Run-Step([string]$name, [string]$logName, [string[]]$nodeArgs) {
  $log = Join-Path $out $logName
  Write-Host ""
  Write-Host "== $name =="
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $node @nodeArgs *> $log } catch { Write-Host ("step error: " + $_.Exception.Message) }
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prevEap
  if (Test-Path $log) { Get-Content $log -Encoding utf8 -ErrorAction SilentlyContinue | Select-Object -Last 40 | ForEach-Object { Write-Host $_ } }
  $script:steps[$name] = [ordered]@{ exitCode = $code; log = $log }
  return $code
}

# 1) audit
# E1: Gate env snapshot. Explicit -EnvSnapshot/-EnvPs1; else auto-detect r71 gate ps1; else audit envGate fails (missing snapshot) -> gate fail.
$envSnapshotArg = $opts.EnvSnapshot
$envPs1Arg = $opts.EnvPs1
if (-not $opts.SkipEnvCheck -and -not $envSnapshotArg -and -not $envPs1Arg) {
  if ($env:TODAY_ALIGN_ENV_SNAPSHOT -and (Test-Path $env:TODAY_ALIGN_ENV_SNAPSHOT)) { $envSnapshotArg = $env:TODAY_ALIGN_ENV_SNAPSHOT }
  elseif ($env:TODAY_ALIGN_ENV_PS1 -and (Test-Path $env:TODAY_ALIGN_ENV_PS1)) { $envPs1Arg = $env:TODAY_ALIGN_ENV_PS1 }
  elseif (Test-Path 'D:\r3tmp\start-r71-gate.ps1') { $envPs1Arg = 'D:\r3tmp\start-r71-gate.ps1'; Write-Host "auto env-ps1: $envPs1Arg" }
}
$auditArgs = @('scripts/today-align/audit.mjs', '--owner', $opts.Owner, '--data', $data, '--json', (Join-Path $out 'audit.json'))
if ($base) { $auditArgs += @('--base', $base) }
if ($opts.Root) { $auditArgs += @('--root', $opts.Root) }
if ($envSnapshotArg) { $auditArgs += @('--env-snapshot', $envSnapshotArg) }
if ($envPs1Arg) { $auditArgs += @('--env-ps1', $envPs1Arg) }
if ($opts.SkipEnvCheck) { $auditArgs += '--skip-env-check' }
if ($authn) { $auditArgs += @('--authn', $authn) }
if ($opts.Now) { $auditArgs += @('--now', $opts.Now) }
if ($opts.Strict) { $auditArgs += '--strict' }
if ($opts.Trend) { $auditArgs += '--trend'; if ($opts.TrendFrom) { $auditArgs += @('--trend-from', $opts.TrendFrom) } }
$auditExit = Run-Step 'audit' 'audit-summary.txt' $auditArgs

$ownerId = $null
$auditJson = Join-Path $out 'audit.json'
if (Test-Path $auditJson) {
  try { $ownerId = (Get-Content $auditJson -Raw | ConvertFrom-Json).owner } catch { }
}

# 2) red proofs
$redExit = 0
if (-not $opts.SkipRedProofs) {
  $redExit = Run-Step 'red-proofs' 'red-proofs.log' @('scripts/today-align/red-proofs.mjs', '--out', (Join-Path $out 'red-proofs.json'), '--before-data', $data)
} else { $steps['red-proofs'] = [ordered]@{ exitCode = $null; skipped = $true } }

# 3) audit self tests
$selfExit = 0
if (-not $opts.SkipSelfTest) {
  $selfExit = Run-Step 'audit-self-test' 'audit-self-test.txt' @('--test', 'scripts/today-align/audit.test.mjs')
} else { $steps['audit-self-test'] = [ordered]@{ exitCode = $null; skipped = $true } }

# 4) coverage-scan (P0 agent; optional — never created/modified by A1)
$coverageExit = 0
$covScript = if ($opts.CoverageScript) { $opts.CoverageScript } else { Join-Path $repo 'scripts\today-align\coverage-scan.mjs' }
if (-not $opts.SkipCoverage -and (Test-Path $covScript)) {
  $covScriptArg = $covScript
  if ($opts.Root -and -not $opts.CoverageScript) { $mainCov = Join-Path $opts.Root 'scripts\today-align\coverage-scan.mjs'; if (Test-Path $mainCov) { $covScriptArg = $mainCov } }
  $covArgs = @($covScriptArg, '--data', $data, '--out', (Join-Path $out 'coverage-scan.json'))
  if ($ownerId) { $covArgs += @('--owner', $ownerId) }
  $coverageExit = Run-Step 'coverage-scan' 'coverage-scan.log' $covArgs
} else {
  $steps['coverage-scan'] = [ordered]@{ exitCode = $null; skipped = $true; note = 'coverage-scan.mjs not present in this branch or skipped' }
}

# 5) optional p5
$p5Exit = 0
if ($opts.WithP5) {
  $p5Exit = Run-Step 'p5' 'p5.log' @('scripts/run-p5.cjs')
} else { $steps['p5'] = [ordered]@{ exitCode = $null; skipped = $true } }

$ok = ($auditExit -eq 0) -and ($redExit -eq 0) -and ($selfExit -eq 0) -and ($coverageExit -eq 0) -and ($p5Exit -eq 0)
$meta = [ordered]@{
  schemaVersion = 'today-align-run-v1'
  startedAt = $startedAt
  finishedAt = (Get-Date).ToUniversalTime().ToString('o')
  argv = @($args | ForEach-Object { [string]$_ })
  config = [ordered]@{ owner = $opts.Owner; data = $data; base = $base; authn = $authn; out = $out; root = $opts.Root; envSnapshot = $envSnapshotArg; envPs1 = $envPs1Arg; skipEnvCheck = $opts.SkipEnvCheck; strict = $opts.Strict; trend = $opts.Trend }
  steps = $steps
  outputs = [ordered]@{
    audit = $auditJson
    redProofs = if (Test-Path (Join-Path $out 'red-proofs.json')) { Join-Path $out 'red-proofs.json' } else { $null }
    auditSelfTest = if (Test-Path (Join-Path $out 'audit-self-test.txt')) { Join-Path $out 'audit-self-test.txt' } else { $null }
    coverageScan = if (Test-Path (Join-Path $out 'coverage-scan.json')) { Join-Path $out 'coverage-scan.json' } else { $null }
  }
  exitCode = if ($ok) { 0 } else { 1 }
  note = 'Read-only gate; never writes production data or view-data/view-authn; temp red-proof workspace removed.'
}
$meta | ConvertTo-Json -Depth 8 | Set-Content -Path (Join-Path $out 'run-meta.json') -Encoding UTF8

Write-Host ""
Write-Host "== Today-Align run summary =="
Write-Host "data=$data base=$base"
Write-Host "out=$out"
Write-Host "audit exit=$auditExit  red-proofs exit=$redExit  self-test exit=$selfExit  coverage exit=$coverageExit  p5 exit=$p5Exit"
Write-Host "outputs: audit=$(Join-Path $out 'audit.json') ; red-proofs=$(Join-Path $out 'red-proofs.json') ; self-test=$(Join-Path $out 'audit-self-test.txt') ; meta=$(Join-Path $out 'run-meta.json')"
Write-Host ("OVERALL EXIT CODE: " + $(if ($ok) { 0 } else { 1 }))
exit $(if ($ok) { 0 } else { 1 })
