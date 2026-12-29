#Requires -Version 5.1
param(
  [string]$InstallerVersion = '0.2.0'
)

if ($InstallerVersion -cnotmatch '\A(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\z') {
  throw "Invalid installer version: $InstallerVersion"
}
$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$SetupExe = Join-Path $RepoRoot ("dist-installer\Sovereign-Suite-Setup-$InstallerVersion.exe")
if (-not (Test-Path $SetupExe)) { throw "Missing installer: $SetupExe" }

$TempRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$InstallDir = Join-Path $TempRoot 'SovereignSuiteSmoke'
$InnoLog = Join-Path $TempRoot 'inno-install.log'
$UninstallLog = Join-Path $TempRoot 'inno-uninstall.log'
if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
if (Test-Path $InnoLog) { Remove-Item -Force $InnoLog }
if (Test-Path $UninstallLog) { Remove-Item -Force $UninstallLog }

function Write-InnoLog {
  param([string]$Path)
  if (Test-Path -LiteralPath $Path) {
    Write-Host "----- $Path -----"
    Get-Content -LiteralPath $Path | ForEach-Object { Write-Host $_ }
    Write-Host "----- end $Path -----"
  } else {
    Write-Host "Inno log was not created: $Path"
  }
}

# Unsigned CI builds can carry a zone mark; clear it before launching Setup.
Unblock-File -Path $SetupExe -ErrorAction SilentlyContinue

Write-Host "Silent install to $InstallDir"
# PrivilegesRequired=lowest: stay in per-user mode on the admin runner.
# /SP- skips the startup prompt that /VERYSILENT still shows by default.
$setupArgs = @(
  '/SP-',
  '/VERYSILENT',
  '/SUPPRESSMSGBOXES',
  '/NORESTART',
  '/CURRENTUSER',
  ('/DIR="{0}"' -f $InstallDir),
  ('/LOG="{0}"' -f $InnoLog)
)
$setup = Start-Process -FilePath $SetupExe -ArgumentList $setupArgs -Wait -PassThru
if ($setup.ExitCode -ne 0) {
  Write-InnoLog -Path $InnoLog
  throw "Silent install failed with exit $($setup.ExitCode)"
}

$node = Join-Path $InstallDir 'runtime\node.exe'
$launcher = Join-Path $InstallDir 'suite-launcher.mjs'
$desktopWindow = Join-Path $InstallDir 'desktop-window.mjs'
$postInstall = Join-Path $InstallDir 'post-install.mjs'
$versionFile = Join-Path $InstallDir 'installer-version.json'
if (-not (Test-Path $node)) { throw "Bundled node.exe missing at $node" }
if (-not (Test-Path $launcher)) { throw "suite-launcher.mjs missing at $launcher" }
if (-not (Test-Path $desktopWindow)) { throw "desktop-window.mjs missing at $desktopWindow" }
if (-not (Test-Path $postInstall)) { throw "post-install.mjs missing at $postInstall" }
if (-not (Test-Path $versionFile)) { throw "installer-version.json missing at $versionFile" }
$installedVersion = Get-Content -Raw -LiteralPath $versionFile | ConvertFrom-Json
if ($installedVersion.version -cne $InstallerVersion -or $installedVersion.tag -cne "installer-v$InstallerVersion") {
  throw "Installed version does not match installer-v$InstallerVersion"
}

$port = 4173
Write-Host "Starting launcher headless on port $port"
$proc = Start-Process -FilePath $node -ArgumentList @($launcher, '--headless', '--no-browser', '--port', "$port") -WorkingDirectory $InstallDir -PassThru -WindowStyle Hidden

$ok = $false
$url = "http://127.0.0.1:$port/"
for ($i = 0; $i -lt 60; $i++) {
  try {
    $resp = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
    if ($resp.StatusCode -eq 200) { $ok = $true; break }
  } catch {
    Start-Sleep -Seconds 1
  }
}

if ($proc -and -not $proc.HasExited) {
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $proc.Id } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

if (-not $ok) { throw "Smoke test failed: $url did not return HTTP 200" }
Write-Host "HTTP 200 from $url"

# Upgrade must leave books, license activation, and setup.json untouched.
$dataDir = Join-Path $InstallDir 'data\sovereign-accounting'
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
$booksPath = Join-Path $dataDir 'books.sqlite'
$licensePath = Join-Path $dataDir 'license-activation.json'
$setupPath = Join-Path $InstallDir 'setup.json'
Set-Content -LiteralPath $booksPath -Value 'preserve-books' -Encoding ascii
Set-Content -LiteralPath $licensePath -Value '{"keep":true}' -Encoding ascii
if (-not (Test-Path $setupPath)) {
  Set-Content -LiteralPath $setupPath -Value '{"schemaVersion":"sovereign.suite-setup.v1","mode":"join-firm","sharedFolder":null,"installedAt":"2026-01-01T00:00:00.000Z"}' -Encoding ascii
}
$setupBefore = Get-Content -Raw -LiteralPath $setupPath
$upgrade = Start-Process -FilePath $SetupExe -ArgumentList $setupArgs -Wait -PassThru
if ($upgrade.ExitCode -ne 0) {
  Write-InnoLog -Path $InnoLog
  throw "Silent upgrade failed with exit $($upgrade.ExitCode)"
}
if ((Get-Content -Raw -LiteralPath $booksPath) -notmatch 'preserve-books') { throw 'Upgrade overwrote data/sovereign-accounting/books.sqlite' }
if ((Get-Content -Raw -LiteralPath $licensePath) -notmatch '"keep":true') { throw 'Upgrade overwrote license-activation.json' }
if ((Get-Content -Raw -LiteralPath $setupPath) -ne $setupBefore) { throw 'Upgrade overwrote setup.json' }

$uninstaller = Get-ChildItem -Path $InstallDir -Filter 'unins*.exe' | Select-Object -First 1
if (-not $uninstaller) { throw 'Uninstaller not found' }
$uninArgs = @(
  '/VERYSILENT',
  '/SUPPRESSMSGBOXES',
  '/NORESTART',
  ('/LOG="{0}"' -f $UninstallLog)
)
$unin = Start-Process -FilePath $uninstaller.FullName -ArgumentList $uninArgs -Wait -PassThru
if ($unin.ExitCode -ne 0) {
  Write-InnoLog -Path $UninstallLog
  throw "Uninstall failed with exit $($unin.ExitCode)"
}
Write-Host 'Smoke test passed'
