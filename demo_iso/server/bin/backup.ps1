param(
  [string]$OutDir = "",
  [switch]$IncludeSessions
)

$ErrorActionPreference = "Stop"

$serverDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$rootDir = Resolve-Path (Join-Path $serverDir "..")
$OutDir = if ($OutDir) { $OutDir } else { (Join-Path $rootDir "backups") }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$zipPath = Join-Path $OutDir "demo_iso-server-backup_$ts.zip"
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

$staging = Join-Path $OutDir ("_staging_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $staging | Out-Null

try {
  $backupRoot = Join-Path $staging "demo_iso_server_backup"
  New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null

  $storage = Join-Path $serverDir "storage"
  if (Test-Path $storage) { Copy-Item -Recurse -Force -Path $storage -Destination (Join-Path $backupRoot "storage") }

  $users = Join-Path $serverDir "users.json"
  if (Test-Path $users) { Copy-Item -Force -Path $users -Destination (Join-Path $backupRoot "users.json") }

  $cfg = Join-Path $serverDir "config.json"
  if (Test-Path $cfg) { Copy-Item -Force -Path $cfg -Destination (Join-Path $backupRoot "config.json") }

  if ($IncludeSessions) {
    $sessions = Join-Path $serverDir "sessions"
    if (Test-Path $sessions) { Copy-Item -Recurse -Force -Path $sessions -Destination (Join-Path $backupRoot "sessions") }
  }

  Compress-Archive -Path (Join-Path $staging "*") -DestinationPath $zipPath
  Write-Host "OK: $zipPath"
} finally {
  if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
}

