#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$LockPath = Join-Path $PSScriptRoot 'modules.lock.json'
$StageDir = Join-Path $RepoRoot 'stage'
$ModulesSrc = Join-Path $RepoRoot 'modules-src'
$Lock = Get-Content -Raw -Path $LockPath | ConvertFrom-Json

$NpmCmd = if ($env:OS -eq 'Windows_NT') { 'npm.cmd' } else { 'npm' }

function Invoke-Checked {
  param([string]$FilePath, [string[]]$ArgumentList, [string]$WorkingDirectory)
  Write-Host ">> $FilePath $($ArgumentList -join ' ')  (cwd=$WorkingDirectory)"
  $p = Start-Process -FilePath $FilePath -ArgumentList $ArgumentList -WorkingDirectory $WorkingDirectory -Wait -PassThru -NoNewWindow
  if ($p.ExitCode -ne 0) {
    throw "$FilePath $($ArgumentList -join ' ') failed with exit $($p.ExitCode)"
  }
}

function Get-ModuleSourceDir {
  param($Module)
  if ($Module.name -eq 'sovereign-accounting') {
    $pkg = Join-Path $RepoRoot 'package.json'
    if (Test-Path $pkg) {
      $json = Get-Content -Raw $pkg | ConvertFrom-Json
      if ($json.name -eq 'sovereign-accounting') {
        Write-Host "Building sovereign-accounting from checked-out HEAD"
        return $RepoRoot
      }
    }
  }
  $dest = Join-Path $ModulesSrc $Module.name
  if (-not (Test-Path (Join-Path $dest 'package.json'))) {
    throw "Missing checkout for $($Module.name) at $dest"
  }
  return $dest
}

if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Path (Join-Path $StageDir 'app\modules') | Out-Null
New-Item -ItemType Directory -Path (Join-Path $StageDir 'runtime') | Out-Null

foreach ($module in $Lock.modules) {
  $src = Get-ModuleSourceDir $module
  Write-Host "=== $($module.name) from $src ==="
  Invoke-Checked -FilePath $NpmCmd -ArgumentList @('ci', '--no-audit', '--no-fund') -WorkingDirectory $src
  Invoke-Checked -FilePath $NpmCmd -ArgumentList @('run', 'build') -WorkingDirectory $src
  $packDir = Join-Path $env:TEMP ("pack-" + $module.name)
  if (Test-Path $packDir) { Remove-Item -Recurse -Force $packDir }
  New-Item -ItemType Directory -Path $packDir | Out-Null
  Invoke-Checked -FilePath $NpmCmd -ArgumentList @('pack', '--pack-destination', $packDir) -WorkingDirectory $src
  $tgz = Get-ChildItem -Path $packDir -Filter '*.tgz' | Select-Object -First 1
  if (-not $tgz) { throw "npm pack produced no tarball for $($module.name)" }
  $unpackDir = Join-Path $packDir 'unpack'
  New-Item -ItemType Directory -Path $unpackDir | Out-Null
  Invoke-Checked -FilePath 'tar' -ArgumentList @('-xzf', $tgz.FullName, '-C', $unpackDir) -WorkingDirectory $packDir
  $packageDir = Join-Path $unpackDir 'package'
  if (-not (Test-Path $packageDir)) { throw "Packed tarball for $($module.name) has no package/ folder" }
  $dest = Join-Path $StageDir ("app\modules\" + $module.name)
  New-Item -ItemType Directory -Path $dest | Out-Null
  Copy-Item -Path (Join-Path $packageDir '*') -Destination $dest -Recurse -Force
}

$nodeUrl = $Lock.node.windowsX64Zip
$nodeSha = $Lock.node.sha256.ToLowerInvariant()
$zipPath = Join-Path $env:TEMP 'node-v24.24.0-win-x64.zip'
Write-Host "Downloading $nodeUrl"
Invoke-WebRequest -Uri $nodeUrl -OutFile $zipPath
$actual = (Get-FileHash -Algorithm SHA256 -Path $zipPath).Hash.ToLowerInvariant()
if ($actual -ne $nodeSha) {
  throw "Node zip SHA-256 mismatch. Expected $nodeSha got $actual"
}
$nodeUnpack = Join-Path $env:TEMP 'node-v24.24.0-win-x64'
if (Test-Path $nodeUnpack) { Remove-Item -Recurse -Force $nodeUnpack }
Expand-Archive -Path $zipPath -DestinationPath $env:TEMP -Force
Copy-Item -Path (Join-Path $nodeUnpack '*') -Destination (Join-Path $StageDir 'runtime') -Recurse -Force
if (-not (Test-Path (Join-Path $StageDir 'runtime\node.exe'))) {
  throw 'Bundled runtime\node.exe is missing after Node unpack'
}

Copy-Item (Join-Path $PSScriptRoot 'SovereignSuite.cmd') (Join-Path $StageDir 'SovereignSuite.cmd') -Force
Copy-Item (Join-Path $PSScriptRoot 'SovereignSuite.vbs') (Join-Path $StageDir 'SovereignSuite.vbs') -Force
Copy-Item (Join-Path $PSScriptRoot 'suite-launcher.mjs') (Join-Path $StageDir 'suite-launcher.mjs') -Force
Copy-Item (Join-Path $PSScriptRoot 'desktop-window.mjs') (Join-Path $StageDir 'desktop-window.mjs') -Force
Copy-Item (Join-Path $PSScriptRoot 'setup-schema.mjs') (Join-Path $StageDir 'setup-schema.mjs') -Force
Copy-Item (Join-Path $PSScriptRoot 'post-install.mjs') (Join-Path $StageDir 'post-install.mjs') -Force
Copy-Item (Join-Path $PSScriptRoot 'START-HERE.txt') (Join-Path $StageDir 'START-HERE.txt') -Force
Copy-Item $LockPath (Join-Path $StageDir 'modules.lock.json') -Force

Write-Host "Stage ready at $StageDir"
