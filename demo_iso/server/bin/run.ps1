param(
  [int]$Port = 8081,
  [string]$BindHost = "0.0.0.0",
  [string]$SessionSecret = "",
  [string]$BootstrapAdminPassword = "",
  [switch]$Foreground
)

$ErrorActionPreference = "Stop"

$serverDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$pidPath = Join-Path $serverDir "run.pid"

if (Test-Path $pidPath) {
  try {
    $pid = [int](Get-Content $pidPath -Raw)
    $p = Get-Process -Id $pid -ErrorAction SilentlyContinue
    if ($p) {
      Write-Host "Already running: pid=$pid"
      exit 0
    }
  } catch {
    # ignore
  }
  Remove-Item -Force $pidPath -ErrorAction SilentlyContinue
}

$env:DEMO_ISO_PORT = [string]$Port
$env:DEMO_ISO_HOST = [string]$BindHost
if ($SessionSecret) { $env:DEMO_ISO_SESSION_SECRET = $SessionSecret }
if ($BootstrapAdminPassword) { $env:DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD = $BootstrapAdminPassword }

if ($Foreground) {
  Write-Host ("Starting in foreground on " + $BindHost + ":" + $Port + " ...")
  node (Join-Path $serverDir "index.js")
  exit $LASTEXITCODE
}

Write-Host ("Starting in background on " + $BindHost + ":" + $Port + " ...")
$proc = Start-Process -FilePath "node" -ArgumentList @((Join-Path $serverDir "index.js")) -WorkingDirectory $serverDir -PassThru -WindowStyle Hidden
Set-Content -Encoding ASCII -Path $pidPath -Value ([string]$proc.Id)
Write-Host "OK: pid=$($proc.Id) (pid file: run.pid)"
