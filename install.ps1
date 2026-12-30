<#
.SYNOPSIS
  Install agy-paper-workbench (论文工作台) into Antigravity plugins directory on Windows.
#>
param(
  [switch]$Build,
  [switch]$SkipBuild,
  [string]$TargetDir
)

$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "未检测到 Node.js。请先安装 Node.js >= 22.13.0 (https://nodejs.org/)。"
  exit 1
}

$nodeArgs = @((Join-Path $ScriptDir 'install.mjs'))
if ($Build) { $nodeArgs += '--build' }
if ($SkipBuild) { $nodeArgs += '--skip-build' }
if ($TargetDir) { $nodeArgs += "--target-dir=$TargetDir" }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
