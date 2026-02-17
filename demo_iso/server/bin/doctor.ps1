param(
  [int]$Port = 8081
)

$ErrorActionPreference = "Stop"

function Say([string]$msg) { Write-Host $msg }
function Warn([string]$msg) { Write-Host ("WARN: " + $msg) }
function Ok([string]$msg) { Write-Host ("OK: " + $msg) }

$serverDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$storageDir = Join-Path $serverDir "storage"
$sessionsDir = Join-Path $serverDir "sessions"
$backupDir = Join-Path $storageDir "backups"
$usersPath = Join-Path $serverDir "users.json"
$configPath = Join-Path $serverDir "config.json"
$configExample = Join-Path $serverDir "config.example.json"

Say "demo_iso doctor (LAN 产品版)"
Say ""

try { Ok ("node " + (& node -v)) } catch { Warn "node not found in PATH" }
try { Ok ("npm  " + (& npm -v)) } catch { Warn "npm not found in PATH" }

Say ""

# Port availability (best-effort): if something is already listening, surface it.
try {
  $con = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($con) {
    $pids = ($con | Select-Object -ExpandProperty OwningProcess | Sort-Object -Unique)
    Warn "Port $Port is already in use (PID(s): $($pids -join ', ')). Set DEMO_ISO_PORT or config.json."
  } else {
    Ok "Port $Port is free."
  }
} catch {
  Warn "Port check skipped (Get-NetTCPConnection not available)."
}

Say ""

if (Test-Path $configPath) {
  Ok "Found config.json"
  try {
    $cfg = Get-Content $configPath -Raw | ConvertFrom-Json
    $secret = [string]($cfg.sessionSecret)
    if (-not $secret -or $secret.ToUpper().Contains("CHANGE_ME")) { Warn "config.json sessionSecret looks like a placeholder." }
    $auth = [string]($cfg.authEnabled)
    if ($auth -and $auth -ne "1") { Warn "authEnabled is disabled (authEnabled != 1)." }
    $tf = [string]($cfg.tenantsFile)
    if ($tf) { Ok ("config.json tenantsFile=" + $tf) }
    $sd = [string]($cfg.storageDir)
    if ($sd) {
      if ([System.IO.Path]::IsPathRooted($sd)) { $storageDir = $sd } else { $storageDir = Join-Path $serverDir $sd }
    }
    $ssd = [string]($cfg.sessionsDir)
    if ($ssd) {
      if ([System.IO.Path]::IsPathRooted($ssd)) { $sessionsDir = $ssd } else { $sessionsDir = Join-Path $serverDir $ssd }
    } elseif ($sd) {
      $sessionsDir = Join-Path $storageDir "sessions"
    }
    $uf = [string]($cfg.usersFile)
    if ($uf) {
      if ([System.IO.Path]::IsPathRooted($uf)) { $usersPath = $uf } else { $usersPath = Join-Path $serverDir $uf }
    }
  } catch {
    Warn "config.json exists but cannot be parsed as JSON."
  }
} else {
  Warn "config.json not found (optional). Template: config.example.json"
  if (Test-Path $configExample) { Ok "Found config.example.json" }
}

if ($env:DEMO_ISO_SESSION_SECRET) {
  $envSecret = [string]($env:DEMO_ISO_SESSION_SECRET)
  if ($envSecret.ToUpper().Contains("CHANGE_ME")) { Warn "DEMO_ISO_SESSION_SECRET looks like a placeholder." }
}

Say ""

New-Item -ItemType Directory -Force -Path $storageDir | Out-Null
New-Item -ItemType Directory -Force -Path $sessionsDir | Out-Null
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

try {
  $probe = Join-Path $storageDir ("write_probe_" + [Guid]::NewGuid().ToString("N") + ".tmp")
  Set-Content -Encoding UTF8 -Path $probe -Value "probe"
  Remove-Item -Force $probe
  Ok "storage/ is writable."
} catch {
  Warn "storage/ is not writable."
}

try {
  $probe = Join-Path $sessionsDir ("write_probe_" + [Guid]::NewGuid().ToString("N") + ".tmp")
  Set-Content -Encoding UTF8 -Path $probe -Value "probe"
  Remove-Item -Force $probe
  Ok "sessions/ is writable."
} catch {
  Warn "sessions/ is not writable."
}

try {
  $probe = Join-Path $backupDir ("write_probe_" + [Guid]::NewGuid().ToString("N") + ".tmp")
  Set-Content -Encoding UTF8 -Path $probe -Value "probe"
  Remove-Item -Force $probe
  Ok "storage/backups/ is writable."
} catch {
  Warn "storage/backups/ is not writable."
}

Say ""

if (Test-Path $usersPath) {
  Ok "Found users.json"
  try {
    $users = Get-Content $usersPath -Raw | ConvertFrom-Json
    $arr = @()
    if ($users -is [System.Collections.IEnumerable]) { $arr = @($users) }
    $plain = @($arr | Where-Object { $_ -and $_.password })
    if ($plain.Count -gt 0) { Warn "Some users have plaintext password field; prefer password_scrypt and remove password." }
    $disabled = @($arr | Where-Object { $_ -and $_.disabled -eq $true })
    if ($disabled.Count -gt 0) { Ok ("Disabled users: " + (($disabled | ForEach-Object { $_.username }) -join ", ")) }
  } catch {
    Warn "users.json exists but cannot be parsed as JSON."
  }
} else {
  Warn "users.json not found (will be created on first server start)."
}

Say ""
Ok "Doctor complete."
