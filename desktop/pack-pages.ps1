# SPDX-License-Identifier: GPL-2.0
# Package two prebuilt inputs verbatim. No bundler or source transformation runs here.
#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$Worker,
    [Parameter(Mandatory)][string]$Adapter,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$AdapterHash,
    [Parameter(Mandatory)][string]$OutputZip
)
$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Worker).Path)
$extension = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Adapter).Path)
if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($extension)) -ne $AdapterHash) {
    throw 'The adapter does not match the Windows desktop workflow checksum.'
}
$module = [Text.Encoding]::UTF8.GetString($source)
if ($module -cnotmatch 'export\s*\{\s*ag\s+as\s+default\s*\}\s*;?\s*$' -or $module.Contains('ForkedgDesktopPages')) {
    throw 'Incompatible Worker export. Use the adapter built for this module.'
}
$footer = [Text.Encoding]::UTF8.GetString($extension).Trim()
if (!$footer.StartsWith(';') -or !$footer.EndsWith('ForkedgDesktopPages.install(ag);')) {
    throw 'Invalid adapter.'
}
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputZip)
if ([IO.Path]::GetExtension($target) -ne '.zip') { throw 'Expected a new ZIP file.' }
$output = [IO.File]::Open($target, 'CreateNew', 'Write', 'None')
try {
    $zip = [IO.Compression.ZipArchive]::new($output, 'Create')
    try {
        $entry = $zip.CreateEntry('_worker.js', 'Optimal').Open()
        try {
            $entry.Write($source,0,$source.Length)
            $entry.Write($extension,0,$extension.Length)
        } finally { $entry.Dispose() }
    } finally { $zip.Dispose() }
} finally { $output.Dispose() }
Get-FileHash -LiteralPath $target
