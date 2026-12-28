#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$SetupExe = Join-Path $RepoRoot 'dist-installer\Sovereign-Suite-Setup-0.2.0.exe'
if (-not (Test-Path $SetupExe)) { throw "Missing installer: $SetupExe" }

$InstallDir = Join-Path $env:RUNNER_TEMP 'SovereignSuiteSmoke'
if (-not $env:RUNNER_TEMP) { $InstallDir = Join-Path $env:TEMP 'SovereignSuiteSmoke' }
if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }

Write-Host "Silent install to $InstallDir"
$setup = Start-Process -FilePath $SetupExe -ArgumentList @('/VERYSILENT', "/DIR=$InstallDir", '/NORESTART', '/SUPPRESSMSGBOXES') -Wait -PassThru
if ($setup.ExitCode -ne 0) { throw "Silent install failed with exit $($setup.ExitCode)" }

$node = Join-Path $InstallDir 'runtime\node.exe'
$launcher = Join-Path $InstallDir 'suite-launcher.mjs'
if (-not (Test-Path $node)) { throw "Bundled node.exe missing at $node" }
if (-not (Test-Path $launcher)) { throw "suite-launcher.mjs missing at $launcher" }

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

if (-not $proc.HasExited) {
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $proc.Id } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

if (-not $ok) { throw "Smoke test failed: $url did not return HTTP 200" }
Write-Host "HTTP 200 from $url"

$uninstaller = Get-ChildItem -Path $InstallDir -Filter 'unins*.exe' | Select-Object -First 1
if (-not $uninstaller) { throw 'Uninstaller not found' }
$unin = Start-Process -FilePath $uninstaller.FullName -ArgumentList @('/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES') -Wait -PassThru
if ($unin.ExitCode -ne 0) { throw "Uninstall failed with exit $($unin.ExitCode)" }
Write-Host 'Smoke test passed'
