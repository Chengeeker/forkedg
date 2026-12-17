# SPDX-License-Identifier: GPL-2.0
# This launcher is for the extracted Windows package and its existing forkedg profile.
#Requires -Version 7.0
param([switch]$Check, [switch]$PortableTemp, [switch]$SystemNode)
$ErrorActionPreference = 'Stop'
$appData = [Environment]::GetFolderPath('ApplicationData')
$profileDir = Join-Path $appData 'forkedg'
$dist = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$exe = Join-Path $dist 'forkedg.exe'
$entry = Join-Path $PSScriptRoot 'browser-main.mjs'
$failure = '请完整解压 Windows 版并使用原 Windows 账户运行。'
$child = $null
$signal = $null
$loaded = $null
$work = $null
$failed = $false

# Some Windows installations let the converter read a job in TEMP but not save its result.
# Use an optional, private per-run directory beside the portable program, never a shared temp.
function New-ForkedgWorkDirectory {
    param([string]$Root)
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
    $dir = [IO.DirectoryInfo]::new((Join-Path $Root ('tmp-' + [Guid]::NewGuid().ToString('N'))))
    [IO.FileSystemAclExtensions]::Create($dir, $acl)
    $actual = [IO.FileSystemAclExtensions]::GetAccessControl($dir)
    $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
        ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Private directory required' }
    return $dir
}

try {
    if (-not $IsWindows -or !(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $entry)) { throw 'Installation' }
    $first = $false
    $signal = [Threading.EventWaitHandle]::new($false, 'AutoReset', 'Local\forkedg.Browser.Open', [ref]$first)
    if (!$first) {
        if ($Check) { throw 'Running' }
        $null = $signal.Set()
        return
    }
    $failure = '请先退出正在运行的 forkedg 桌面版。'
    if (Get-Process -Name forkedg -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) { throw 'Busy' }
    $failure = '找不到原桌面版配置，或当前 Windows 账户无法打开配置。请用创建配置时的账户运行。'
    if (!(Test-Path -LiteralPath (Join-Path $profileDir 'profiles.sqlite') -PathType Leaf)) { throw 'Profile' }
    $settings = Get-Content -LiteralPath (Join-Path $profileDir 'Local State') -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable
    $wrapped = [Convert]::FromBase64String($settings.os_crypt.encrypted_key)
    if ($wrapped.Length -le 5 -or [Text.Encoding]::ASCII.GetString($wrapped,0,5) -cne 'DPAPI') { throw 'Format' }
    $runtime = $exe
    if ($SystemNode) {
        # Do not resolve executables via PATH or the portable application's directory.
        $failure = '此入口需要安装在 Program Files 下、由 OpenJS Foundation 签名的 Node.js 24 或更高版本。'
        $runtime = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'nodejs\node.exe'
        $signature = Get-AuthenticodeSignature -LiteralPath $runtime
        if ($signature.Status -ne 'Valid' -or
            $signature.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'OpenJS Foundation' -or
            (Get-Item -LiteralPath $runtime).VersionInfo.FileMajorPart -lt 24) { throw 'Runtime' }
    }
    $info = [Diagnostics.ProcessStartInfo]::new($runtime)
    $info.WorkingDirectory = $dist
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($name in 'NODE_OPTIONS','NODE_PATH','NODE_DEBUG','NODE_DEBUG_NATIVE','ELECTRON_ENABLE_LOGGING') {
        $null = $info.Environment.Remove($name)
    }
    if ($SystemNode) { $null = $info.Environment.Remove('ELECTRON_RUN_AS_NODE') }
    else { $info.Environment['ELECTRON_RUN_AS_NODE'] = '1' }
    $info.Environment['APPDATA'] = $appData
    if ($PortableTemp) {
        $failure = '无法建立私有临时目录。请使用当前账户可写的本地 NTFS 目录。'
        $work = New-ForkedgWorkDirectory -Root $dist
        $info.Environment['TEMP'] = $work.FullName
        $info.Environment['TMP'] = $work.FullName
    }
    $failure = '无法使用当前 Windows 账户打开原桌面配置。'
    $info.ArgumentList.Add($entry)
    if ($Check) { $info.ArgumentList.Add('--check') }
    $key = [Security.Cryptography.ProtectedData]::Unprotect($wrapped[5..($wrapped.Length-1)], $null, 'CurrentUser')
    try {
        if ($key.Length -ne 32) { throw 'Format' }
        $failure = '本机服务启动失败。请检查 Windows 版程序文件及配置是否完整。'
        $child = [Diagnostics.Process]::Start($info)
        $child.BeginErrorReadLine()
        $pipe = $child.StandardInput.BaseStream
        $pipe.Write($key,0,32)
        $pipe.Flush()
    } finally {
        [Array]::Clear($key,0,$key.Length)
    }
    $loaded = [Threading.EventWaitHandle]::new($false, 'ManualReset', 'Local\forkedg.Browser.Loaded')
    $started = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    $read = $child.StandardOutput.ReadLineAsync()
    while ($true) {
        if (!$read.Wait(450)) {
            if (!$started -and [DateTime]::UtcNow -gt $deadline) { throw 'Timeout' }
            if (!$Check -and $started -and $signal.WaitOne(0)) {
                $null = $loaded.Reset()
                $pipe.WriteByte(1)
                $pipe.Flush()
            }
            continue
        }
        $line = $read.Result
        if ($null -eq $line) { break }
        if ($Check) {
            if ($line -ceq 'checked') { $started = $true }
        } elseif ($line -cmatch '\Ahttp://forkedg-[a-f0-9]{24}\.localhost:\d{1,5}/open#[a-f0-9]{64}\z') {
            $failure = '无法打开默认浏览器，请检查 Windows 的 HTTP 默认应用。'
            Start-Process -FilePath $line
            $started = $true
            $failure = '本机服务已意外退出，请重新打开兼容版。'
        } elseif ($line -ceq 'loaded') {
            $null = $loaded.Set()
        } elseif ($line -ceq 'cfdata') {
            Start-Process -FilePath 'http://127.0.0.1:13336/'
        }
        $line = $null
        $read = $child.StandardOutput.ReadLineAsync()
    }
    if (!$child.WaitForExit(5000)) { throw 'Timeout' }
    if ($child.ExitCode -eq 8) {
        $failure = '本机数据库只读，设置无法保存。请检查当前账户能否写入 forkedg 数据目录。'
        if (!$SystemNode) { $failure += ' 已安装 Node.js 时可以尝试 -SystemNode 启动参数。' }
    }
    if ($child.ExitCode -ne 0 -or !$started) { throw 'Service' }
    if ($Check) { Write-Output 'forkedg profile and local service OK' }
} catch {
    $failed = $true
    if ($Check) { [Console]::Error.WriteLine($failure) }
    else { $null = (New-Object -ComObject WScript.Shell).Popup($failure, 30, 'forkedg 浏览器兼容版', 16) }
} finally {
    if ($child) {
        if (!$child.HasExited) {
            $child.StandardInput.Close()
            if (!$child.WaitForExit(5000)) { $child.Kill($true) }
        }
        $child.Dispose()
    }
    if ($loaded) { $loaded.Dispose() }
    if ($signal) { $signal.Dispose() }
    if ($work) {
        # Never recursively remove leftover files, even on an abnormal exit.
        try { $work.Delete($false) } catch {}
    }
}
if ($failed) { exit 1 }
