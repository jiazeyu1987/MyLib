param(
  [string]$OutDir = "",
  [switch]$IncludeNodeModules
)

$ErrorActionPreference = "Stop"

function Read-JsonFile([string]$Path) {
  if (-not (Test-Path $Path)) { return $null }
  return Get-Content $Path -Raw | ConvertFrom-Json
}

$serverDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$rootDir = Resolve-Path (Join-Path $serverDir "..")
$OutDir = if ($OutDir) { $OutDir } else { (Join-Path $rootDir "dist") }
$pkg = Read-JsonFile (Join-Path $serverDir "package.json")
$ver = if ($pkg -and $pkg.version) { $pkg.version } else { "0.0.0" }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$zipName = if ($IncludeNodeModules) { "demo_iso-lan-product-$ver-offline.zip" } else { "demo_iso-lan-product-$ver.zip" }
$zipPath = Join-Path $OutDir $zipName
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

$staging = Join-Path $OutDir ("_staging_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $staging | Out-Null

try {
  $targetRoot = Join-Path $staging "demo_iso"
  New-Item -ItemType Directory -Force -Path $targetRoot | Out-Null

  # Copy UI assets (exclude server runtime dirs)
  Copy-Item -Recurse -Force -Path (Join-Path $rootDir "data") -Destination (Join-Path $targetRoot "data")
  if (Test-Path (Join-Path $rootDir "assets")) {
    Copy-Item -Recurse -Force -Path (Join-Path $rootDir "assets") -Destination (Join-Path $targetRoot "assets")
  }
  Copy-Item -Force -Path (Join-Path $rootDir "index.html") -Destination (Join-Path $targetRoot "index.html")
  Copy-Item -Force -Path (Join-Path $rootDir "styles.css") -Destination (Join-Path $targetRoot "styles.css")
  Copy-Item -Force -Path (Join-Path $rootDir "app.js") -Destination (Join-Path $targetRoot "app.js")
  Copy-Item -Force -Path (Join-Path $rootDir "README.md") -Destination (Join-Path $targetRoot "README.md")
  if (Test-Path (Join-Path $rootDir "RUNBOOK.md")) {
    Copy-Item -Force -Path (Join-Path $rootDir "RUNBOOK.md") -Destination (Join-Path $targetRoot "RUNBOOK.md")
  }
  if (Test-Path (Join-Path $rootDir "DELIVERY_CHECKLIST.md")) {
    Copy-Item -Force -Path (Join-Path $rootDir "DELIVERY_CHECKLIST.md") -Destination (Join-Path $targetRoot "DELIVERY_CHECKLIST.md")
  }

  # Copy server (exclude node_modules, sessions/storage, local config/users)
  $targetServer = Join-Path $targetRoot "server"
  New-Item -ItemType Directory -Force -Path $targetServer | Out-Null
  Copy-Item -Force -Path (Join-Path $serverDir "index.js") -Destination (Join-Path $targetServer "index.js")
  Copy-Item -Force -Path (Join-Path $serverDir "package.json") -Destination (Join-Path $targetServer "package.json")
  if (Test-Path (Join-Path $serverDir "package-lock.json")) {
    Copy-Item -Force -Path (Join-Path $serverDir "package-lock.json") -Destination (Join-Path $targetServer "package-lock.json")
  }
  Copy-Item -Force -Path (Join-Path $serverDir "README.md") -Destination (Join-Path $targetServer "README.md")
  Copy-Item -Force -Path (Join-Path $serverDir "config.example.json") -Destination (Join-Path $targetServer "config.example.json")
  Copy-Item -Force -Path (Join-Path $serverDir ".gitignore") -Destination (Join-Path $targetServer ".gitignore")
  Copy-Item -Recurse -Force -Path (Join-Path $serverDir "bin") -Destination (Join-Path $targetServer "bin")
  if (Test-Path (Join-Path $serverDir "test")) {
    Copy-Item -Recurse -Force -Path (Join-Path $serverDir "test") -Destination (Join-Path $targetServer "test")
  }
  if ($IncludeNodeModules) {
    $nm = Join-Path $serverDir "node_modules"
    if (Test-Path $nm) {
      Copy-Item -Recurse -Force -Path $nm -Destination (Join-Path $targetServer "node_modules")
    } else {
      Write-Host "WARN: node_modules not found; offline package will still require npm install."
    }
  }

  # Top-level install note
  if ($IncludeNodeModules) {
    $install = @"
Run (LAN product mode):

  cd demo_iso\\server
  npm start

If npm is not available:
  node .\\index.js

If port 8081 is in use:
  `$env:DEMO_ISO_PORT='18081'; npm start

Then open:
  http://localhost:8081

Default user (first run):
  admin / <random password printed once>

To control bootstrap password:
  `$env:DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD='YOUR_PASSWORD'; npm start

For LAN use:
  - Set a strong session secret (DEMO_ISO_SESSION_SECRET or config.json)
  - Replace admin password (see demo_iso\\server\\README.md)

Config template:
  demo_iso\\server\\config.example.json
Setup helper:
  powershell -ExecutionPolicy Bypass -File .\\bin\\setup.ps1

Ops:
  powershell -ExecutionPolicy Bypass -File .\\bin\\doctor.ps1 -Port 8081
  powershell -ExecutionPolicy Bypass -File .\\bin\\backup.ps1
  powershell -ExecutionPolicy Bypass -File .\\bin\\run.ps1 -Port 8081
  powershell -ExecutionPolicy Bypass -File .\\bin\\stop.ps1

Docs:
  demo_iso\\RUNBOOK.md
  demo_iso\\DELIVERY_CHECKLIST.md
Tests:
  cd demo_iso\\server
  npm test
"@
  } else {
    $install = @"
Run (LAN product mode):

  cd demo_iso\\server
  npm install
  npm start

If port 8081 is in use:
  `$env:DEMO_ISO_PORT='18081'; npm start

Then open:
  http://localhost:8081

Default user (first run):
  admin / <random password printed once>

To control bootstrap password:
  `$env:DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD='YOUR_PASSWORD'; npm start

For LAN use:
  - Set a strong session secret (DEMO_ISO_SESSION_SECRET or config.json)
  - Replace admin password (see demo_iso\\server\\README.md)

Config template:
  demo_iso\\server\\config.example.json
Setup helper:
  powershell -ExecutionPolicy Bypass -File .\\bin\\setup.ps1

Ops:
  powershell -ExecutionPolicy Bypass -File .\\bin\\doctor.ps1 -Port 8081
  powershell -ExecutionPolicy Bypass -File .\\bin\\backup.ps1
  powershell -ExecutionPolicy Bypass -File .\\bin\\run.ps1 -Port 8081
  powershell -ExecutionPolicy Bypass -File .\\bin\\stop.ps1

Docs:
  demo_iso\\RUNBOOK.md
  demo_iso\\DELIVERY_CHECKLIST.md
Tests:
  cd demo_iso\\server
  npm test
"@
  }
  Set-Content -Encoding UTF8 -Path (Join-Path $targetRoot "INSTALL.txt") -Value $install

  Compress-Archive -Path (Join-Path $staging "*") -DestinationPath $zipPath
  Write-Host "OK: $zipPath"
} finally {
  if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
}
