# Builds the client, starts the server (one port for both) and opens the host screen.
# Usage: start.cmd [-NoBrowser] [-Port 3000]
param([switch]$NoBrowser, [int]$Port = 3000)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
Set-Location (Split-Path $PSScriptRoot -Parent)
$hostUrl = "http://localhost:$Port/host"

function Test-PortBusy { [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) }

if (Test-PortBusy) {
  Write-Host "Порт $Port уже занят. Если это «Веселуха», открой $hostUrl; иначе запусти start.cmd -Port 3001" -ForegroundColor Yellow
  exit 1
}

if (-not (Test-Path node_modules)) {
  Write-Host 'Ставлю зависимости...'
  npm.cmd ci --no-audit --no-fund --loglevel=error
  if ($LASTEXITCODE) { exit $LASTEXITCODE }
}

Write-Host 'Собираю фронт...'
npm.cmd run build --silent
if ($LASTEXITCODE) { exit $LASTEXITCODE }

$env:PORT = $Port
$server = Start-Process node -ArgumentList '--import', 'tsx', 'server/index.ts' -NoNewWindow -PassThru
$null = $server.Handle # keeps ExitCode readable after the process ends
try {
  $ready = $false
  for ($i = 0; $i -lt 60 -and -not $ready -and -not $server.HasExited; $i++) {
    Start-Sleep -Milliseconds 250
    $ready = Test-PortBusy
  }
  if (-not $ready) { Write-Host 'Сервер не запустился.' -ForegroundColor Red; exit 1 }
  Write-Host 'Готово. Остановить: Ctrl+C или закрыть окно.' -ForegroundColor Green
  if (-not $NoBrowser) { Start-Process $hostUrl }
  $server.WaitForExit()
  exit $server.ExitCode
} finally {
  if (-not $server.HasExited) { Stop-Process -Id $server.Id -Force }
}
