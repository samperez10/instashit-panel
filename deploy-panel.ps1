# One-command Cloudflare deploy for InstaShit Panel (Windows PowerShell).
#
#   .\deploy-panel.ps1
#
# If PowerShell blocks the script, run this once in the same window:
#   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
#
# Or run it without changing the policy:
#   powershell -ExecutionPolicy Bypass -File .\deploy-panel.ps1
#
# Environment alternatives:
#   $env:PANEL_NAME = 'instashit-panel'
#   $env:PANEL_D1_NAME = 'instashit-db'
#   $env:CLOUDFLARE_API_TOKEN = '...'
#   .\deploy-panel.ps1
param(
  [string]$Name = $env:PANEL_NAME,
  [string]$DatabaseName = $env:PANEL_D1_NAME,
  [string]$DatabaseId = $env:PANEL_D1_ID,
  [switch]$SkipInstall,
  [switch]$SkipBuild,
  [switch]$DryRun,
  [switch]$NoPause,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

trap {
  Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
  if (-not $NoPause) {
    try { Read-Host 'Press Enter to close' | Out-Null } catch { }
  }
  exit 1
}

if ($Help) {
  Write-Host 'Usage: .\deploy-panel.ps1'
  Write-Host ''
  Write-Host 'Prompts for a Worker name and a D1 database, then deploys.'
  Write-Host ''
  Write-Host 'Options:'
  Write-Host '  -Name <worker>          Worker name (default: instashit-panel)'
  Write-Host '  -DatabaseName <name>    D1 database name (default: instashit-db)'
  Write-Host '  -DatabaseId <uuid>      Existing D1 database UUID; skips create/list'
  Write-Host '  -SkipInstall            Do not run npm ci'
  Write-Host '  -SkipBuild              Do not run npm run build'
  Write-Host '  -DryRun                 Prepare and build, but do not deploy'
  Write-Host '  -NoPause                Do not wait for Enter at the end'
  exit 0
}

function Write-Step($message) { Write-Host $message }
function Fail($message) { throw $message }

function Read-Default($prompt, $default) {
  $answer = Read-Host "$prompt [$default]"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $default }
  return $answer.Trim()
}

function Confirm-Default($prompt, $default = 'y') {
  $answer = Read-Host "$prompt [$default]"
  if ([string]::IsNullOrWhiteSpace($answer)) { $answer = $default }
  return $answer -match '^(y|yes)$'
}

Write-Step 'InstaShit Panel · Cloudflare deploy'
Write-Step ''

if (-not (Test-Path 'package.json')) { Fail "package.json not found in $Root" }
if (-not (Test-Path 'wrangler.jsonc')) { Fail "wrangler.jsonc not found in $Root" }
if ([string]::IsNullOrWhiteSpace($Name)) { $Name = 'instashit-panel' }
if ([string]::IsNullOrWhiteSpace($DatabaseName)) { $DatabaseName = 'instashit-db' }

# ---------------------------------------------------------------- Node.js --
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail 'Node.js 22.12+ is required. Install it from https://nodejs.org/ and rerun.'
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Fail 'npm.cmd was not found. Reinstall Node.js with npm.'
}

$nodeCheck = @'
const [a, b] = process.versions.node.split('.').map(Number);
process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1);
'@
& node -e $nodeCheck
if ($LASTEXITCODE -ne 0) { Fail "Node.js 22.12+ is required (found $(& node --version))." }
Write-Step "Node.js     $(& node --version)"

# --------------------------------------------------------------- packages --
if (-not $SkipInstall) {
  if (-not (Test-Path 'node_modules/wrangler/bin/wrangler.js') -and -not (Test-Path 'node_modules/.bin/wrangler.cmd')) {
    Write-Step 'Installing dependencies (npm ci)...'
    if (Test-Path 'package-lock.json') { & npm.cmd ci } else { & npm.cmd install }
    if ($LASTEXITCODE -ne 0) { Fail 'Dependency installation failed. Fix the error above and retry.' }
  }
}

# Resolve the Wrangler command once. Prefer the project version, then a global
# install, then npx. Using node directly avoids the npm.ps1 execution policy.
$WranglerBase = @()
if (Test-Path 'node_modules/wrangler/bin/wrangler.js') {
  $WranglerBase = @('node', 'node_modules/wrangler/bin/wrangler.js')
} elseif (Get-Command wrangler -ErrorAction SilentlyContinue) {
  $WranglerBase = @('wrangler')
} else {
  $WranglerBase = @('npx.cmd', '--yes', 'wrangler@4')
}

function Invoke-Wrangler {
  param(
    [switch]$AllowFailure,
    [switch]$Quiet,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$WranglerArgs
  )
  $exe = $WranglerBase[0]
  $prefix = @($WranglerBase | Select-Object -Skip 1)
  $all = @($prefix) + @($WranglerArgs)
  $output = & $exe @all 2>&1
  $code = $LASTEXITCODE
  if ($code -ne 0 -and -not $AllowFailure) {
    throw "Wrangler failed with exit code $code."
  }
  if ($Quiet) { return $code }
  return ($output | Out-String)
}

# ------------------------------------------------------------------ login --
$whoami = Invoke-Wrangler -AllowFailure -Quiet whoami
if ($whoami -ne 0) {
  if ($env:CLOUDFLARE_API_TOKEN) {
    Fail 'Cloudflare rejected CLOUDFLARE_API_TOKEN. Check that it can edit Workers and D1 for the account, then retry.'
  }
  Write-Step ''
  Write-Step 'A browser will open so you can authorise Wrangler.'
  Invoke-Wrangler login | Out-Host
}
Write-Step 'Cloudflare  logged in'

# --------------------------------------------------------------------- D1 --
function Find-Database {
  $raw = Invoke-Wrangler -AllowFailure d1 list --json
  try {
    $rows = $raw | ConvertFrom-Json
    foreach ($row in $rows) {
      if ($row.name -eq $DatabaseName) {
        if ($row.uuid) { return $row.uuid }
        return $row.id
      }
    }
  } catch { }
  return $null
}

Write-Step ''
if (-not [string]::IsNullOrWhiteSpace($DatabaseId)) {
  Write-Step "D1 database  $DatabaseId (from -DatabaseId)"
} else {
  $DatabaseName = Read-Default 'D1 database name' $DatabaseName
  Write-Step "Looking for D1 database '$DatabaseName'..."
  $DatabaseId = Find-Database
  if ([string]::IsNullOrWhiteSpace($DatabaseId)) {
    Write-Step "No database named '$DatabaseName' was found."
    Write-Step ''
    Write-Step 'Create it in Cloudflare → Storage & databases → D1, or let this script create it now.'
    if (Confirm-Default "Create D1 database '$DatabaseName'?" 'y') {
      $createOutput = Invoke-Wrangler d1 create $DatabaseName
      $createOutput | Out-Host
      $DatabaseId = Find-Database
      if ([string]::IsNullOrWhiteSpace($DatabaseId)) {
        $match = [regex]::Match($createOutput, 'database_id\s*=\s*"([^"]+)"')
        if ($match.Success) { $DatabaseId = $match.Groups[1].Value }
      }
    }
  }
  if ([string]::IsNullOrWhiteSpace($DatabaseId)) {
    Fail 'No D1 database selected. Create one in the dashboard and rerun with -DatabaseId <uuid>.'
  }
  Write-Step "D1 database  $DatabaseName · $DatabaseId"
}

# --------------------------------------------------------- worker name ------
if ([string]::IsNullOrWhiteSpace($env:PANEL_NAME)) {
  $Name = Read-Default 'Worker name' $Name
}
if ([string]::IsNullOrWhiteSpace($Name)) { Fail 'Worker name cannot be empty.' }

# ------------------------------------------------------- deploy config ------
$Config = '.wrangler.deploy.json'
Write-Step ''
Write-Step "Writing $Config..."
$env:PANEL_NAME = $Name
$env:PANEL_DB_NAME = $DatabaseName
$env:PANEL_DB_ID = $DatabaseId
$env:PANEL_CONFIG = $Config
& node 'tools/deploy-config.mjs'
if ($LASTEXITCODE -ne 0) { Fail 'Could not generate the deploy config.' }

# ------------------------------------------------------------------ build --
if (-not $SkipBuild) {
  Write-Step 'Building the panel...'
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { Fail 'Build failed. Fix the error above and retry.' }
} else {
  Write-Step 'Skipping build (-SkipBuild).'
}

if ($DryRun) {
  Write-Step ''
  Write-Step "Dry run complete. Config written to $Config; nothing was deployed."
  if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
  exit 0
}

# ----------------------------------------------------------------- deploy --
Write-Step ''
Write-Step "Deploying Worker '$Name'..."
$output = Invoke-Wrangler deploy --config $Config
$output | Out-Host
$url = ([regex]::Matches($output, 'https://[^\s]+') | Select-Object -Last 1).Value

Write-Step ''
Write-Step '------------------------------------------------------------'
Write-Step "Deployed: $Name"
if ($url) {
  Write-Step "URL:      $url"
} else {
  Write-Step "Open Cloudflare → Workers & Pages → $Name to find the URL."
}
Write-Step ''
Write-Step 'First run:'
Write-Step '  1. Open the URL and create the administrator (12+ character password).'
Write-Step '  2. Add an InstaBox account with a machines:write API key.'
Write-Step '  3. Enable keepalive on a machine, or connect a Telegram bot.'
Write-Step ''
Write-Step "The generated $Config is local and ignored by Git."
Write-Step 'Keep the administrator password and API keys out of the repository.'
Write-Step '------------------------------------------------------------'

if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
