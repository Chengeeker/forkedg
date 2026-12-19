# SPDX-License-Identifier: MIT
param([Parameter(Mandatory)][ValidateSet('CFData', 'Pages')][string]$ProductName, [switch]$Verify)
$name = 'AppInfo'
$program = $ProductName
$privacy = $ProductName
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$output = Join-Path $root "build/app-info/$ProductName"
$license = if ($ProductName -eq 'CFData') { Join-Path $root 'local-cfdata/LICENSE' } else { Join-Path $root 'LICENSE' }
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$refs = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'
$null = New-Item -ItemType Directory -Force -Path $output
$notices = Join-Path $output 'Notices.txt'
$label = if ($ProductName -eq 'CFData') { 'CFData Local launcher and PoemMisty/CFData-WEB v1.8.5' } else { 'forkedg Pages deployment tool' }
$terms = $label + "`r`n`r`n" + [IO.File]::ReadAllText($license) + "`r`n`r`nAppInfo`r`n`r`n" + [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'LICENSE'))
[IO.File]::WriteAllText($notices, $terms, (New-Object Text.UTF8Encoding($false)))
$license = $notices
$options = @(
    '/nologo', '/optimize+', '/codepage:65001', '/platform:anycpu', "/lib:$refs",
    '/reference:System.Net.Http.dll', '/reference:System.Runtime.Serialization.dll',
    '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll',
    "/resource:$license,Notices", "/resource:$PSScriptRoot\$privacy.txt,Privacy",
    "$PSScriptRoot\AppInfo.cs", "$PSScriptRoot\$program.cs"
)
& $csc /target:winexe "/out:$output\$name.exe" @options
if ($LASTEXITCODE) { throw 'Application build failed' }
if (!$Verify) { return }
& $csc /target:exe /main:InfoTests "/out:$output\InfoTests.exe" @options "$PSScriptRoot\InfoTests.cs"
if ($LASTEXITCODE) { throw 'Test build failed' }
Push-Location $output
try {
    & .\InfoTests.exe
    if ($LASTEXITCODE) { throw 'Application checks failed' }
} finally { Pop-Location }
