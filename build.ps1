<#
.SYNOPSIS
    DSHCadReader 一键构建与打包脚本
.DESCRIPTION
    用于 Codex / 开发者快速构建 C# 插件、打包自解压安装程序或运行核心回归。
.PARAMETER BuildInstaller
    是否编译打包安装程序（输出到 dist 目录）
.PARAMETER Test
    是否运行核心回归测试
#>
param(
    [switch]$Rebuild,
    [switch]$BuildInstaller,
    [switch]$Test
)

$ErrorActionPreference = 'Stop'
$projectDir = $PSScriptRoot
$pluginDll = Join-Path $projectDir 'bin\Release\net48\DSHCadReader.dll'

Write-Host "=== DSHCadReader Build & Utility ===" -ForegroundColor Cyan
Write-Host "Project directory: $projectDir"

function Resolve-DotNetSdk {
    $candidates = @(
        (Get-Command dotnet -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
        (Join-Path $env:LOCALAPPDATA 'DSHCadReader\dotnet-sdk\dotnet.exe'),
        (Join-Path $env:LOCALAPPDATA 'DSHCadReader2024\dotnet-sdk\dotnet.exe'),
        (Join-Path $env:TEMP 'dsh-dotnet-sdk\dotnet.exe')
    )
    foreach ($candidate in $candidates) {
        if (-not $candidate -or -not (Test-Path -LiteralPath $candidate)) { continue }
        $sdks = & $candidate --list-sdks 2>$null
        if ($LASTEXITCODE -eq 0 -and $sdks) { return $candidate }
    }
    return $null
}

# 检查/构建 C# 插件（日常开发只编译 DLL，不触发打包）
if ($Rebuild -or -not (Test-Path -LiteralPath $pluginDll)) {
    $dotnet = Resolve-DotNetSdk
    if ($dotnet) {
        Write-Host "Building Release x64 DLL with $dotnet..." -ForegroundColor Cyan
        & $dotnet build (Join-Path $projectDir 'DSHCadReader.csproj') -c Release /p:PlatformTarget=x64
        if ($LASTEXITCODE -ne 0) { throw "dotnet build failed with exit code $LASTEXITCODE" }
    } else {
        throw "dotnet SDK not found. Please build DSHCadReader.csproj via Visual Studio 2022 (Release x64)."
    }
}

$dllInfo = Get-Item -LiteralPath $pluginDll
Write-Host "[OK] Release DLL ready ($($dllInfo.Length) bytes, Last modified: $($dllInfo.LastWriteTime))" -ForegroundColor Green

# 打包安装程序
if ($BuildInstaller) {
    Write-Host "Building installer package..." -ForegroundColor Cyan
    $installerScript = Join-Path $projectDir 'installer\Build-Installer.ps1'
    & powershell -ExecutionPolicy Bypass -File $installerScript
    Write-Host "[OK] Installer successfully built in dist/." -ForegroundColor Green
}

# 运行回归测试
if ($Test) {
    Write-Host "Running unified smoke test..." -ForegroundColor Cyan
    $testScript = Join-Path $projectDir '.verification\unified\smoke.mjs'
    & node $testScript --release
    if ($LASTEXITCODE -ne 0) {
        throw "Unified smoke test failed with exit code $LASTEXITCODE"
    }
    Write-Host "[OK] Unified smoke test passed." -ForegroundColor Green
}

Write-Host "Done." -ForegroundColor Cyan
