# Tomorrow 定时任务 tick（每 60 秒）——独立于 Next 进程，靠 guardian token 全量跑
$ErrorActionPreference = 'SilentlyContinue'
$base = 'http://127.0.0.1:3803'
$token = 'fixture-guardian-secret'
while ($true) {
  try {
    $r = Invoke-WebRequest -Uri "$base/api/tomorrow/routines/tick" -Method POST -TimeoutSec 20 `
      -Headers @{ 'x-guardian-token' = $token; 'content-type' = 'application/json'; 'x-requested-with' = 'fetch' } `
      -Body '{}' -UseBasicParsing
    $j = $r.Content | ConvertFrom-Json
    if ($j.totals.executed -gt 0 -or $j.totals.failed -gt 0) {
      "[{0}] tick owners={1} executed={2} failed={3}" -f (Get-Date -Format 'HH:mm:ss'), $j.totals.owners, $j.totals.executed, $j.totals.failed |
        Out-File 'C:\todaycap\routines-tick.log' -Append -Encoding utf8
    }
  } catch { }
  Start-Sleep -Seconds 60
}
