# Tomorrow 内测版 · 一键启动
# 用法: powershell -ExecutionPolicy Bypass -File C:\todaycap\start-all.ps1
# 说明: 从 demo\.env.local 读全部配置；起 3803 / 8091 / cpolar / tick；健康检查。

$ErrorActionPreference = 'Continue'
$DEMO = 'D:\chatgpt today验证路径\demo-acceptance'
$NODE = 'D:\node.exe'
$LOGDIR = 'C:\todaycap\logs'
if (-not (Test-Path $LOGDIR)) { New-Item -ItemType Directory -Force -Path $LOGDIR | Out-Null }

function Say($msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  $line | Out-File (Join-Path $LOGDIR 'start-all.log') -Append -Encoding utf8
  Write-Host $line
}

function PortOpen($port) {
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $c.Connect('127.0.0.1', $port)
    return $true
  } catch {
    return $false
  } finally {
    try { $c.Close() } catch {}
  }
}

# ---------- 1. 主服务 3803 ----------
if (PortOpen 3803) {
  Say '3803 已在监听，跳过'
} else {
  Say '启动主服务 3803'
  $envFile = Join-Path $DEMO '.env.local'
  if (Test-Path $envFile) {
    $lines = Get-Content $envFile -Encoding utf8
    foreach ($line in $lines) {
      $t = $line.Trim()
      if ($t.Length -eq 0) { continue }
      if ($t.StartsWith('#')) { continue }
      $eq = $t.IndexOf('=')
      if ($eq -le 0) { continue }
      $k = $t.Substring(0, $eq).Trim()
      $v = $t.Substring($eq + 1).Trim()
      if ($k.Length -gt 0) {
        [System.Environment]::SetEnvironmentVariable($k, $v)
      }
    }
  }
  [System.Environment]::SetEnvironmentVariable('NODE_ENV', 'production')
  [System.Environment]::SetEnvironmentVariable('PORT', '3803')
  [System.Environment]::SetEnvironmentVariable('TZ', 'Asia/Shanghai')
  [System.Environment]::SetEnvironmentVariable('NODE_OPTIONS', '--max-old-space-size=4096')
  Start-Process -FilePath $NODE -ArgumentList ('"' + $DEMO + '\server-3803.js"') -WorkingDirectory $DEMO -RedirectStandardOutput (Join-Path $DEMO 'view-out.log') -RedirectStandardError (Join-Path $DEMO 'view-err.log') -WindowStyle Hidden
  Start-Sleep -Seconds 22
  if (PortOpen 3803) { Say '3803 启动成功' } else { Say '3803 启动失败，看 view-err.log' }
}

# ---------- 2. 语音桥 8091 ----------
$VOICE = 'D:\chatgpt today验证路径\voice-bridge'
if (Test-Path (Join-Path $VOICE 'server.mjs')) {
  if (PortOpen 8091) {
    Say '8091 已在监听，跳过'
  } else {
    Say '启动语音桥 8091'
    $vEnv = Join-Path $VOICE '.env'
    if (Test-Path $vEnv) {
      foreach ($line in (Get-Content $vEnv -Encoding utf8)) {
        $t = $line.Trim()
        if ($t.Length -eq 0 -or $t.StartsWith('#')) { continue }
        $eq = $t.IndexOf('=')
        if ($eq -le 0) { continue }
        [System.Environment]::SetEnvironmentVariable($t.Substring(0, $eq).Trim(), $t.Substring($eq + 1).Trim())
      }
    }
    Start-Process -FilePath $NODE -ArgumentList ('"' + $VOICE + '\server.mjs"') -WorkingDirectory $VOICE -RedirectStandardOutput (Join-Path $VOICE 'out.log') -RedirectStandardError (Join-Path $VOICE 'err.log') -WindowStyle Hidden
    Start-Sleep -Seconds 6
    if (PortOpen 8091) { Say '8091 启动成功' } else { Say '8091 未监听（语音降级 HTTP 兜底）' }
  }
} else {
  Say '未找到 voice-bridge，跳过'
}

# ---------- 3. cpolar ----------
$cpolarExe = 'C:\Program Files\cpolar\cpolar.exe'
if (Test-Path $cpolarExe) {
  $cp = Get-Process cpolar -ErrorAction SilentlyContinue
  if ($cp) {
    Say 'cpolar 已运行'
  } else {
    Say '启动 cpolar 隧道'
    Start-Process -FilePath $cpolarExe -ArgumentList 'start', 'default' -WindowStyle Hidden
    Start-Sleep -Seconds 8
    Say 'cpolar 启动（公网地址看 dashboard.cpolar.com/status）'
  }
} else {
  Say '未找到 cpolar，公网不可用（LAN 仍可用）'
}

# ---------- 4. tick 定时器 ----------
$tickPs = 'C:\todaycap\routines-tick.ps1'
if (Test-Path $tickPs) {
  $running = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -ne $null -and $_.CommandLine.Contains('routines-tick') }
  if ($running) {
    Say 'tick 定时器已运行'
  } else {
    Say '启动 tick 定时器'
    Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $tickPs -WindowStyle Hidden
  }
}

# ---------- 5. 健康检查 ----------
Start-Sleep -Seconds 2
$code = 'unknown'
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3803/api/health' -UseBasicParsing -TimeoutSec 15
  $code = $r.StatusCode
} catch {
  $code = 'ERR'
}
Say ('健康检查 /api/health = ' + $code)

Write-Host ''
Write-Host '=== 启动完成 ===' -ForegroundColor Green
Write-Host '  本地:  http://127.0.0.1:3803'
Write-Host '  LAN:   https://192.168.18.4:8443'
Write-Host '  公网:  https://31529052.r3.cpolar.cn'
Write-Host '  日志:  C:\todaycap\logs\start-all.log'
Write-Host '  账号:  beta01~beta05 / Tomorrow2026 ; admin / admin-2026'
