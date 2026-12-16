# Chengeeker, 2026-12-16. GPL-2.0. See ../../LICENSE.
param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Prepare the Windows converter on a GitHub Actions Windows runner only.'
}
$source = 'https://github.com/asdlokj1qpi233/subconverter'
$commit = '7fbb5215cc929075527162fd61b2c133db8b2f38'
$artifact = "$source/releases/download/v0.9.9/subconverter_win64.7z"
$sha256 = 'a1220252e62416e35a7bffedb6c444ff40434ab12187abb720b3405dc1d132bd'
$stage = Join-Path $env:RUNNER_TEMP ("converter-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
$archive = Join-Path $stage 'subconverter.7z'
Invoke-WebRequest -Uri $artifact -OutFile $archive -MaximumRetryCount 3
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha256) {
    throw 'Unexpected converter archive SHA-256.'
}
& 7z x $archive "-o$stage" -y
if ($LASTEXITCODE -ne 0) { throw 'Unable to extract converter.' }
$executables = @(Get-ChildItem -LiteralPath $stage -File -Recurse -Filter 'subconverter.exe')
if ($executables.Count -ne 1) { throw 'Expected exactly one converter executable.' }
$dir = $executables[0].DirectoryName
if (Test-Path -LiteralPath $Destination) { throw 'Please use a fresh converter directory.' }
$null = New-Item -ItemType Directory -Path $Destination
Copy-Item -LiteralPath $executables[0].FullName -Destination $Destination
Get-ChildItem -LiteralPath $dir -File -Filter '*.dll' | Copy-Item -Destination $Destination
Copy-Item -LiteralPath (Join-Path $dir 'snippets/emoji.txt') -Destination $Destination
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/asdlokj1qpi233/subconverter/$commit/LICENSE" -OutFile (Join-Path $Destination 'LICENSE') -MaximumRetryCount 3
Invoke-WebRequest -Uri "$source/archive/$commit.zip" -OutFile (Join-Path $Destination 'source.zip') -MaximumRetryCount 3
@(
    'subconverter v0.9.9, independent CLI, GNU GPL v3'
    $artifact
    "SHA-256 $sha256"
    "Source $source/tree/$commit (also see source.zip)"
) | Set-Content -LiteralPath (Join-Path $Destination 'SOURCE.txt') -Encoding utf8
