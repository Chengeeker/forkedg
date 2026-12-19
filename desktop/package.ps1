# SPDX-License-Identifier: GPL-2.0
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Use the Windows desktop workflow.' }
$root = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
$runtime = Join-Path $PSScriptRoot 'node_modules/electron/dist'
# Electron 42+ fetches the platform binary on first run. Packaging copies it before any app launch.
if (-not (Test-Path -LiteralPath (Join-Path $runtime 'electron.exe'))) {
    & (Join-Path $PSScriptRoot 'node_modules/.bin/install-electron.cmd') --no
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $runtime 'electron.exe'))) {
        throw 'Electron runtime installation failed.'
    }
}
$dist = Join-Path $root 'build/windows/forkedg'
if (Test-Path -LiteralPath $dist) { throw 'Use an empty output directory' }
$null = New-Item -ItemType Directory -Path $dist
Get-ChildItem -LiteralPath $runtime | Where-Object Name -ne 'resources' | Copy-Item -Destination $dist -Recurse
Rename-Item -LiteralPath (Join-Path $dist 'electron.exe') -NewName 'forkedg.exe'
$app = Join-Path $dist 'resources/app'
$null = New-Item -ItemType Directory -Path $app
$metadata = Get-Content -LiteralPath 'desktop/package.json' -Raw | ConvertFrom-Json
$metadata.PSObject.Properties.Remove('devDependencies')
$metadata.main = 'desktop/main.mjs'
$metadata | ConvertTo-Json | Set-Content -Encoding utf8NoBOM -LiteralPath (Join-Path $app 'package.json')
$files = @(
    'LICENSE','login/index.html','admin/index.html','cdn-cgi/trace',
    'shared/runtime.mjs','shared/network.mjs','panel/config.mjs','panel/worker.mjs','panel/subscriptions.mjs','panel/public.mjs',
    'desktop/backup.mjs','desktop/main.mjs','desktop/home.css','desktop/home.html','desktop/home.js','desktop/ui.mjs',
    'desktop/app-info.js','desktop/app-info.mjs','desktop/privacy.txt',
    'desktop/start-browser.ps1','desktop/browser-main.mjs','desktop/browser-server.mjs','desktop/browser-lan.mjs',
    'desktop/platform.mjs','desktop/service.mjs','desktop/storage.mjs','desktop/subscription-server.mjs','desktop/subscriptions.js',
    'desktop/converter/index.mjs','desktop/converter/rules.mjs',
    'shared/cloud-subscription.mjs','desktop/cloud-sync.mjs','desktop/legacy-kv.mjs',
    'desktop/converter/README.md'
)
foreach ($f in $files) {
    $dest = Join-Path $app $f
    $null = New-Item -ItemType Directory -Force -Path (Split-Path $dest -Parent)
    Copy-Item -LiteralPath $f -Destination $dest
}
$null = New-Item -ItemType Directory -Path (Join-Path $app 'desktop/ui')
Copy-Item -LiteralPath 'desktop/ui/vendor' -Recurse -Destination (Join-Path $app 'desktop/ui/vendor')
Copy-Item -LiteralPath 'desktop/converter/bin' -Recurse -Destination (Join-Path $app 'desktop/converter/bin')
Copy-Item -LiteralPath (Join-Path $app 'package.json') -Destination (Join-Path $app 'desktop/package.json')
$notices = Join-Path $app 'desktop/ui/vendor'
Copy-Item -LiteralPath (Join-Path $runtime 'LICENSE') -Destination (Join-Path $notices 'electron-LICENSE.txt')
$chromium = [IO.File]::ReadAllText((Join-Path $runtime 'LICENSES.chromium.html'))
$plain = $chromium -replace '(?is)<(style|script)\b[^>]*>.*?</\1>', '' -replace '(?is)<[^>]*>', ''
$plain = [Net.WebUtility]::HtmlDecode($plain)
[IO.File]::WriteAllText((Join-Path $notices 'chromium-NOTICES.txt'), $plain)
foreach ($name in 'qrcode-LICENSE.txt','leaflet-LICENSE.txt','electron-LICENSE.txt','chromium-NOTICES.txt') {
    if ((Get-Item -LiteralPath (Join-Path $notices $name)).Length -lt 120) { throw 'Missing bundled license' }
}
# Reuse the existing verified Windows CFData build and its corresponding source and license.
$cf = Join-Path $app 'desktop/cfdata'
$null = New-Item -ItemType Directory -Path $cf
$binary = 'cfdata-windows-amd64.exe'
$hash = (Get-Content local-cfdata/upstream.json -Raw | ConvertFrom-Json).assets.$binary
if ((Get-FileHash -LiteralPath "build/local-cfdata/$binary").Hash -ne $hash) { throw 'CFData hash mismatch' }
Copy-Item -LiteralPath "build/local-cfdata/$binary",'local-cfdata/LICENSE','build/local-cfdata/release/CFData-WEB-v1.8.5-source.zip' -Destination $cf
Copy-Item -LiteralPath 'docs/windows-desktop.md' -Destination (Join-Path $dist 'README.md')
Copy-Item -LiteralPath 'LICENSE' -Destination (Join-Path $dist 'LICENSE-forkedg')
# A standalone Windows GUI entry keeps command lines out of Explorer shortcuts.
$browser = Join-Path $dist 'forkedg-browser.exe'
$launcher = Join-Path $app 'desktop/start-browser.ps1'
$launcherSource = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'BrowserLauncher.cs')).Path
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll `
    "/resource:$launcher,start-browser.ps1" "/out:$browser" $launcherSource
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $browser)) { throw 'Browser launcher build failed' }
# Exercise the same event as a second double-click, without opening a browser or user profile in CI.
$created = $false
$signal = [Threading.EventWaitHandle]::new($false, 'AutoReset', 'Local\forkedg.Browser.Open', [ref]$created)
try {
    if (!$created) { throw 'Browser service already running' }
    $check = Start-Process -FilePath $browser -WorkingDirectory $root -WindowStyle Hidden -PassThru
    if (!$check.WaitForExit(10000) -or $check.ExitCode -ne 0 -or !$signal.WaitOne(15000)) {
        throw 'Browser launcher did not reach the existing service'
    }
} finally { $signal.Dispose() }
"https://github.com/Chengeeker/forkedg/tree/$env:GITHUB_SHA" | Set-Content -LiteralPath (Join-Path $dist 'SOURCE.txt')
if (Test-Path -LiteralPath (Join-Path $app 'core')) { throw 'Desktop must not include the forwarding Worker' }
if (Get-ChildItem -LiteralPath $dist -Recurse -File | Where-Object { $_.Name -match '\.sqlite|\.fkg$|\.clixml$|^\.env|^_worker\.js$' }) {
    throw 'Unexpected user data or Worker in desktop package'
}
# Allow a portable installation updated in place to be compared with the entire CI output.
foreach ($item in Get-ChildItem -LiteralPath $dist -Recurse -File) {
    $relative = [IO.Path]::GetRelativePath($dist, $item.FullName).Replace('\','/')
    Write-Output ("[desktop sha256] {0} {1}" -f (Get-FileHash -LiteralPath $item.FullName).Hash, $relative)
}
