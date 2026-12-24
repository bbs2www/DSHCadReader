param([string] $OutputDirectory = (Join-Path (Split-Path $PSScriptRoot -Parent) 'dist'))

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$entry = Get-Content -LiteralPath (Join-Path $project 'harness-mcp.mjs') -Raw
if ($entry -notmatch "serverInfo\s*=\s*\{[^\r\n]*version:\s*'([0-9]+\.[0-9]+\.[0-9]+)'") {
    throw 'Unable to find the MCP version in harness-mcp.mjs.'
}
$version = $Matches[1]
$plugin = Join-Path $project 'bin/Release/net48/DSHCadReader.dll'
if (-not (Test-Path -LiteralPath $plugin -PathType Leaf)) { throw 'Build the x64 Release AutoCAD plugin first.' }
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'The x64 .NET Framework compiler is required.' }

$stage = Join-Path $project ('.verification/installer-' + [Guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'payload'
$pluginDir = Join-Path $payload 'bin/Release/net48'
[IO.Directory]::CreateDirectory($pluginDir) | Out-Null
Get-ChildItem -LiteralPath $project -Filter '*.mjs' -File | Copy-Item -Destination $payload
Copy-Item -LiteralPath $plugin -Destination $pluginDir
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Install-Guide.md') -Destination $payload

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = Join-Path $stage 'payload.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($payload, $zip)
$versionFile = Join-Path $stage 'Version.txt'
[IO.File]::WriteAllText($versionFile, $version, [Text.Encoding]::ASCII)
$built = Join-Path $stage 'Setup.exe'
$source = Join-Path $PSScriptRoot 'Setup.cs'
$compilerArguments = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    '/reference:System.Windows.Forms.dll', '/reference:System.IO.Compression.dll',
    "/resource:$zip,Payload.zip", "/resource:$versionFile,Version.txt", "/out:$built", $source)
& $compiler @compilerArguments
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }

[IO.Directory]::CreateDirectory($OutputDirectory) | Out-Null
$output = Join-Path $OutputDirectory "DSHCadReader-$version-Setup-x64.exe"
[IO.File]::Copy($built, $output, $true)
$digest = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
$checksumLine = "$digest  $([IO.Path]::GetFileName($output))" + [Environment]::NewLine
[IO.File]::WriteAllText($output + '.sha256', $checksumLine, [Text.Encoding]::ASCII)
Write-Output $output
