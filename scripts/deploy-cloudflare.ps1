<#
.SYNOPSIS
  Safe Cloudflare deployment preparation for TOGETHER (Worker: "together").

.DESCRIPTION
  Prompts for the three PUBLIC production values, validates them with the
  same rules as cloudflare.config.ts, exports them ONLY into this process
  environment, then runs build + TypeScript check + cf dry-run. A real
  deploy happens only after you type DEPLOY at the final confirmation.

  Safety properties:
  - Values are never printed (the anon key is prompted as a secure string
    when interactive; nothing is echoed).
  - No local .env values are read or used.
  - No secrets are handled here at all: SUPABASE_SERVICE_ROLE_KEY,
    INVITE_TOKEN_SECRET and MAINTENANCE_SECRET stay dashboard-managed.
  - Missing/invalid values stop the script before any build or deploy.
  - Variables are set for this PowerShell process only ($env: scope).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\deploy-cloudflare.ps1
#>
$ErrorActionPreference = 'Stop'

function Read-Value {
  param([string]$Name, [string]$Prompt, [bool]$Secure = $false)
  if ($Secure -and -not [Console]::IsInputRedirected) {
    $ss = Read-Host $Prompt -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  }
  return (Read-Host $Prompt)
}

function Fail([string]$Message) {
  Write-Host "[deploy] ERROR: $Message" -ForegroundColor Red
  exit 1
}

Write-Host '[deploy] Production Cloudflare deployment preparation for Worker: together' -ForegroundColor Cyan
Write-Host '[deploy] You will be prompted for 3 PUBLIC values. Secrets are NOT requested or touched.'

$supabaseUrl = (Read-Value 'PUBLIC_SUPABASE_URL' 'PUBLIC_SUPABASE_URL (hosted, https://<ref>.supabase.co)').Trim()
$anonKey = (Read-Value 'PUBLIC_SUPABASE_ANON_KEY' 'PUBLIC_SUPABASE_ANON_KEY (public anon key)' $true).Trim()
$siteUrl = (Read-Value 'PUBLIC_SITE_URL' 'PUBLIC_SITE_URL [https://together.saif4hmad.workers.dev]').Trim()
if (-not $siteUrl) { $siteUrl = 'https://together.saif4hmad.workers.dev' }

# --- Validation (mirrors cloudflare.config.ts; values are never printed) ---
try { $uri = [Uri]$supabaseUrl } catch { Fail 'PUBLIC_SUPABASE_URL is not a valid URL.' }
if ($uri.Scheme -ne 'https' -or $uri.Host -notlike '*.supabase.co' -or $uri.Host -in @('localhost', '127.0.0.1')) {
  Fail 'PUBLIC_SUPABASE_URL must be a hosted Supabase HTTPS URL (*.supabase.co); localhost/emulator values are rejected.'
}
if (-not $anonKey) { Fail 'PUBLIC_SUPABASE_ANON_KEY must be non-empty.' }
if ($siteUrl -ne 'https://together.saif4hmad.workers.dev') {
  Fail 'PUBLIC_SITE_URL must be exactly https://together.saif4hmad.workers.dev.'
}
Write-Host '[deploy] Validation passed (values not shown).'

# --- Process-scoped environment only ---
$env:PUBLIC_SUPABASE_URL = $supabaseUrl
$env:PUBLIC_SUPABASE_ANON_KEY = $anonKey
$env:PUBLIC_SITE_URL = $siteUrl

Write-Host '[deploy] Running: npm run build'
npm run build
if ($LASTEXITCODE -ne 0) { Fail 'npm run build failed. Deployment stopped.' }

Write-Host '[deploy] Running: npx tsc --noEmit'
npx tsc --noEmit
if ($LASTEXITCODE -ne 0) { Fail 'TypeScript check failed. Deployment stopped.' }

Write-Host '[deploy] Running: npx cf deploy --dry-run'
npx cf deploy --dry-run
if ($LASTEXITCODE -ne 0) { Fail 'cf dry-run failed. Deployment stopped.' }

Write-Host ''
Write-Host '[deploy] Build, type-check and dry-run passed.' -ForegroundColor Green
$confirm = Read-Value 'CONFIRM' 'Type DEPLOY to deploy Worker "together" now (anything else aborts)'
if ($confirm.Trim() -cne 'DEPLOY') {
  Write-Host '[deploy] Aborted by user. Nothing was deployed.'
  exit 0
}

Write-Host '[deploy] Deploying: npx cf deploy'
npx cf deploy
if ($LASTEXITCODE -ne 0) { Fail 'cf deploy failed.' }
Write-Host '[deploy] Deployment command completed.' -ForegroundColor Green
