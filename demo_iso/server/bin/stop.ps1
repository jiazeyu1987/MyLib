param(
  [switch]$Force
)

$ErrorActionPreference = "Stop"

$serverDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$pidPath = Join-Path $serverDir "run.pid"

if (-not (Test-Path $pidPath)) {
  Write-Host "Not running (run.pid not found)."
  exit 0
}

$targetPid = 0
try { $targetPid = [int](Get-Content $pidPath -Raw) } catch { $targetPid = 0 }
if ($targetPid -le 0) {
  Remove-Item -Force $pidPath -ErrorAction SilentlyContinue
  Write-Host "Invalid pid file removed."
  exit 0
}

$p = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
if (-not $p) {
  Remove-Item -Force $pidPath -ErrorAction SilentlyContinue
  Write-Host "Stale pid file removed."
  exit 0
}

if ($Force) {
  Stop-Process -Id $targetPid -Force
} else {
  Stop-Process -Id $targetPid
}

Remove-Item -Force $pidPath -ErrorAction SilentlyContinue
Write-Host "OK: stopped pid=$targetPid"
