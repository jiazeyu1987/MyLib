param(
  [string]$Out = "",
  [int]$Port = 8081,
  [string]$Host = "0.0.0.0",
  [string]$AuthEnabled = "1",
  [string]$ProductName = "法规符合性审阅助手",
  [string]$TenantsFile = "data/tenants.json",
  [string]$StorageDir = "",
  [string]$SessionsDir = "",
  [string]$UsersFile = "",
  [string]$SessionSecret = "",
  [string]$AllowOrigins = "",
  [int]$ServerAuditMaxBytes = 10485760,
  [int]$ServerAuditMaxFiles = 8,
  [string]$AutoBackupEnabled = "1",
  [int]$AutoBackupIntervalMinutes = 60,
  [int]$AutoBackupMaxFiles = 24,
  [string]$LlmMode = "mock",
  [string]$LlmEndpoint = "",
  [string]$LlmModel = "",
  [string]$LlmApiKey = "",
  [int]$LlmTimeoutMs = 30000,
  [switch]$Overwrite
)

$ErrorActionPreference = "Stop"

function Say([string]$msg) { Write-Host $msg }
function Warn([string]$msg) { Write-Host ("WARN: " + $msg) }
function Ok([string]$msg) { Write-Host ("OK: " + $msg) }

function New-RandomSecret([int]$bytes = 32) {
  $buf = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
  $b64 = [Convert]::ToBase64String($buf)
  return $b64.Replace("+", "-").Replace("/", "_").TrimEnd("=")
}

$serverDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$outPath = if ($Out) { $Out } else { (Join-Path $serverDir "config.json") }

if ((Test-Path $outPath) -and (-not $Overwrite)) {
  Warn ("config.json already exists: " + $outPath)
  Warn "Use -Overwrite to replace it."
  exit 1
}

if (-not $SessionSecret) {
  $SessionSecret = New-RandomSecret 32
  Ok "Generated random sessionSecret."
}

$origins = @()
if ($AllowOrigins) {
  $origins = $AllowOrigins.Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ }
}

$cfg = [ordered]@{
  host = $Host
  port = $Port
  authEnabled = $AuthEnabled
  sessionSecret = $SessionSecret
  productName = $ProductName
  allowOrigins = $origins
  tenantsFile = $TenantsFile
  serverAuditMaxBytes = $ServerAuditMaxBytes
  serverAuditMaxFiles = $ServerAuditMaxFiles
  autoBackupEnabled = $AutoBackupEnabled
  autoBackupIntervalMinutes = $AutoBackupIntervalMinutes
  autoBackupMaxFiles = $AutoBackupMaxFiles
  llm = @{
    mode = $LlmMode
    endpoint = $LlmEndpoint
    model = $LlmModel
    apiKey = $LlmApiKey
    timeoutMs = $LlmTimeoutMs
  }
}
if ($StorageDir) { $cfg.storageDir = $StorageDir }
if ($SessionsDir) { $cfg.sessionsDir = $SessionsDir }
if ($UsersFile) { $cfg.usersFile = $UsersFile }

$json = $cfg | ConvertTo-Json -Depth 4
Set-Content -Encoding UTF8 -Path $outPath -Value $json

Say ""
Ok ("config.json written: " + $outPath)
Say ""
Say "Next steps:"
Say "  1) (Recommended) Set a bootstrap admin password:"
Say "     `$env:DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD='YOUR_PASSWORD'"
Say "  2) Start server:"
Say "     npm start"
Say "  3) Run doctor:"
Say "     powershell -ExecutionPolicy Bypass -File .\\bin\\doctor.ps1 -Port $Port"
