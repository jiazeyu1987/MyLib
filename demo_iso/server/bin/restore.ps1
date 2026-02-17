param(
  [Parameter(Mandatory = $true)]
  [string]$ZipPath,
  [switch]$Force
)

$ErrorActionPreference = "Stop"

$serverDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$ZipPath = Resolve-Path $ZipPath

if (-not $Force) {
  Write-Error "Refusing to overwrite without -Force. Example: powershell -File .\\bin\\restore.ps1 -ZipPath .\\backups\\demo_iso-server-backup_YYYYMMDD_HHMMSS.zip -Force"
}

$staging = Join-Path $env:TEMP ("demo_iso_restore_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $staging | Out-Null

try {
  Expand-Archive -Path $ZipPath -DestinationPath $staging -Force

  $root = Join-Path $staging "demo_iso_server_backup"
  if (-not (Test-Path $root)) { throw "Invalid backup zip: missing demo_iso_server_backup/ root folder." }

  $storage = Join-Path $root "storage"
  if (Test-Path $storage) {
    Copy-Item -Recurse -Force -Path $storage -Destination (Join-Path $serverDir "storage")
  }

  $users = Join-Path $root "users.json"
  if (Test-Path $users) { Copy-Item -Force -Path $users -Destination (Join-Path $serverDir "users.json") }

  $cfg = Join-Path $root "config.json"
  if (Test-Path $cfg) { Copy-Item -Force -Path $cfg -Destination (Join-Path $serverDir "config.json") }

  $sessions = Join-Path $root "sessions"
  if (Test-Path $sessions) {
    Copy-Item -Recurse -Force -Path $sessions -Destination (Join-Path $serverDir "sessions")
  }

  Write-Host "OK: restored into $serverDir"
} finally {
  if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
}

