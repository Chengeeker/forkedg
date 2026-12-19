# SPDX-License-Identifier: GPL-2.0
# Windows PowerShell 5.1; save with UTF-8 BOM.
param([switch]$RefreshSecrets, [switch]$RefreshToken)
$ErrorActionPreference = 'Stop'

function 转为明文([Security.SecureString]$值) {
    return [Net.NetworkCredential]::new('', $值).Password
}

function 读取部署输入([string]$提示, [switch]$密文) {
    Write-Host ''
    $输入 = if ($密文) { Read-Host $提示 -AsSecureString } else { Read-Host $提示 }
    Write-Host ''
    return $输入
}

function 生成接口错误([string]$方法, [string]$路径, [int]$状态码, $代码) {
    $错误码 = @($代码 | Where-Object { [string]$_ -match '^\d+$' }) -join ','
    $操作 = 'Cloudflare API 请求'
    $提示 = @('请检查对应接口的权限、资源范围和控制台状态。')
    if ($路径 -match '/pages/projects') {
        $操作 = 'Pages 项目请求'
        if ($方法 -eq 'GET' -and $路径 -match '/pages/projects/[^/?]+$') { $操作 = '读取 Pages 项目配置' }
        if ($方法 -eq 'DELETE') { $操作 = '删除 Pages 项目' }
        if ($方法 -eq 'POST' -and $路径.EndsWith('/pages/projects')) { $操作 = '创建 Pages 项目' }
        if ($路径 -match '/deployments') { $操作 = 'Pages 部署请求' }
        if ($路径 -match '/domains') { $操作 = if ($方法 -eq 'DELETE') { '解除 Pages 自定义域名关联' } else { 'Pages 自定义域名请求' } }
        if ($方法 -eq 'DELETE' -and $状态码 -eq 400 -and $代码 -contains 8000028) {
            $提示 = @(
                'Cloudflare 仍检测到自定义域名关联，需先解除关联才能删除项目；这不是 KV ID 错误。'
                '加密恢复记录已保留，请使用最新版脚本再次运行；它会先解除关联，重建后恢复。'
                '若自定义域名列表已为空仍报此错，请在控制台核对关联状态或联系 Cloudflare；不要删除 KV 或本机备份。'
            )
        }
        if ($状态码 -in @(401,403)) {
            $提示 = @(
                'Pages 接口拒绝了当前 Token；这不是 KV ID 格式错误。'
                '请核对实际粘贴的 Token 是否就是刚修改权限的那一条，且账号范围包含目标 Account ID。'
                '需要 Cloudflare Pages 编辑 / Pages Write，不是 Page Rules（页面规则）权限。'
                '同时检查令牌有效期和客户端 IP 限制；账号令牌、个人令牌的列表各自独立。'
                '如需更换本机保存的 Token，运行 refresh-pages-token.cmd；不要删除项目或 KV。'
            )
        }
    } elseif ($路径 -match '/storage/kv/namespaces') {
        $操作 = if ($方法 -eq 'POST') { '创建 KV 命名空间' } else { '读取 KV 命名空间' }
        if ($状态码 -in @(401,403)) {
            $提示 = @('KV 接口拒绝了当前 Token；请检查目标账号的 KV 读取权限（创建时需编辑权限）。','这是授权失败，不能据此判断 KV ID 格式无效；不要删除原 KV。')
        } elseif ($状态码 -eq 404 -and $路径 -match '/storage/kv/namespaces/[a-fA-F0-9]{32}$') {
            $提示 = @('项目保存的 KV 命名空间 ID 已不存在或当前账号无法找到它。再次部署不会把失效绑定静默替换为新存储。', (KV缺失恢复说明))
        }
    }
    $错误 = [Exception]::new((@("$操作 失败（HTTP $状态码，错误码 $错误码）。") + $提示) -join [Environment]::NewLine)
    $错误.Data['status'] = $状态码
    return $错误
}

function 保存部署状态($路径, $状态) {
    $密文 = ConvertTo-SecureString ($状态 | ConvertTo-Json -Depth 100 -Compress) -AsPlainText -Force
    $临时路径 = "$路径.new"
    $密文 | Export-Clixml -LiteralPath $临时路径 -Encoding UTF8
    # Read back before replacing the previous recoverable state.
    $校验 = 转为明文 (Import-Clixml -LiteralPath $临时路径)
    if (-not ($校验 | ConvertFrom-Json).account) { throw '本地加密备份校验失败，已停止。' }
    Move-Item -LiteralPath $临时路径 -Destination $路径 -Force
}

function 读取部署状态($路径) {
    try { return (转为明文 (Import-Clixml -LiteralPath $路径) | ConvertFrom-Json) }
    catch { throw '无法读取本地加密备份。请使用原 Windows 用户和电脑，不要删除备份后重试。' }
}

function 检查删除范围($状态, [string]$路径) {
    $项目路径 = "/accounts/$($状态.account)/pages/projects/$($状态.name)"
    if ($路径 -ceq $项目路径) { return }
    foreach ($域名 in $状态.domains) {
        if ($状态.phase -ne 'prepared' -or [Uri]::CheckHostName($域名) -ne [UriHostNameType]::Dns -or $域名 -notmatch '\.' -or $域名 -like '*.pages.dev') { continue }
        if ($路径 -ceq "$项目路径/domains/$([Uri]::EscapeDataString($域名))") { return }
    }
    throw '禁止删除目标项目及恢复记录中的自定义域名关联之外的资源。'
}

function 调用CF接口($状态, [string]$方法, [string]$路径, $内容 = $null, [switch]$表单) {
    if ($状态.account -notmatch '^[a-fA-F0-9]{32}$' -or $状态.name -notmatch '^[a-z0-9][a-z0-9-]{0,57}$') { throw '账号 ID 或项目名格式不正确。' }
    if ($状态.token -notmatch '^[A-Za-z0-9_-]{20,256}$') { throw '部署 Token 格式不正确。' }
    if (-not $路径.StartsWith("/accounts/$($状态.account)/")) { throw '接口账号不匹配。' }
    if ($方法 -eq 'DELETE') { 检查删除范围 $状态 $路径 }
    if ($方法 -notin @('GET', 'POST', 'DELETE')) { throw '不支持的接口操作。' }
    Add-Type -AssemblyName System.Net.Http
    $处理器 = [Net.Http.HttpClientHandler]::new()
    $处理器.AllowAutoRedirect = $false
    $客户端 = [Net.Http.HttpClient]::new($处理器)
    $客户端.Timeout = [TimeSpan]::FromSeconds(45)
    $请求 = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($方法), "https://api.cloudflare.com/client/v4$路径")
    $请求.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $状态.token)
    if ($表单) {
        $请求.Content = [Net.Http.MultipartFormDataContent]::new()
        $请求.Content.Add([Net.Http.StringContent]::new([string]$内容), 'branch')
    } elseif ($null -ne $内容) {
        $请求.Content = [Net.Http.StringContent]::new(($内容 | ConvertTo-Json -Depth 100 -Compress), [Text.Encoding]::UTF8, 'application/json')
    }
    try {
        try { $响应 = $客户端.SendAsync($请求).GetAwaiter().GetResult() }
        catch { throw 'Cloudflare 请求超时或网络失败，结果可能尚未确认。备份已保留，请再次运行恢复。' }
        $状态码 = [int]$响应.StatusCode
        try { $数据 = $响应.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json }
        catch { $数据 = $null }
        if (-not $响应.IsSuccessStatusCode -or $null -eq $数据 -or $数据.success -ne $true) {
            throw (生成接口错误 $方法 $路径 $状态码 @($数据.errors | ForEach-Object { $_.code }))
        }
        return $数据.result
    } finally {
        if ($响应) { $响应.Dispose() }
        $请求.Dispose(); $客户端.Dispose()
    }
}

function 获取现有项目($状态) {
    try { return 调用CF接口 $状态 GET "/accounts/$($状态.account)/pages/projects/$($状态.name)" }
    catch { if ($_.Exception.Data['status'] -eq 404) { return $null }; throw }
}

function 选择部署方式 {
    Write-Host ''
    Write-Host '1：初次部署（创建新项目）'
    Write-Host '2：再次部署（保留 KV，删除并重建已有项目）'
    $应用信息 = Join-Path (Split-Path $PSScriptRoot -Parent) 'AppInfo.exe'
    if (Test-Path -LiteralPath $应用信息 -PathType Leaf) { Write-Host 'I：应用信息' }
    do {
        $选择 = (读取部署输入 '本次是否为初次部署？请输入 1 或 2').Trim()
        if ($选择 -eq 'I' -and (Test-Path -LiteralPath $应用信息 -PathType Leaf)) {
            & $应用信息
            continue
        }
        if ($选择 -in @('1','2')) { return $选择 }
        Write-Host '请输入数字 1 或 2；按 Ctrl+C 可退出。'
    } while ($true)
}

function 输入项目名称([string]$默认名称 = '') {
    Write-Host '项目名称示例：forkedg（小写英文字母、数字、短横线，最长 58 位）。'
    Write-Host '正确：forkedg；错误：https://forkedg.pages.dev/admin、forkedg.pages.dev、我的项目。'
    Write-Host '初次部署：自己起一个名称；再次部署：填写 Cloudflare → Workers & Pages 中原项目的名称，不一定等于 GitHub 仓库名。'
    do {
        $提示 = if ($默认名称) { "项目名称（回车使用 $默认名称）" } else { '项目名称' }
        $名称 = (读取部署输入 $提示).Trim()
        if (-not $名称) { $名称 = $默认名称 }
        if ($名称 -cmatch '^[a-z0-9][a-z0-9-]{0,57}$') { return $名称 }
        Write-Host '格式不正确，请只填项目名称，例如 forkedg，不含网址、斜杠、空格或下划线。'
    } while ($true)
}

function 解析GitHub仓库地址([string]$输入) {
    $值 = $输入.Trim()
    $仓库 = $null
    if ($值 -match '^(?<Owner>[A-Za-z0-9-]+)/(?<Repo>[A-Za-z0-9_.-]+)/?$') {
        $仓库 = "$($Matches.Owner)/$($Matches.Repo)" -replace '(?i)\.git$', ''
    } else {
        $uri = $null
        if (-not [Uri]::TryCreate($值, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.Host -notin @('github.com', 'www.github.com') -or $uri.UserInfo) {
            throw '仓库格式不正确，请粘贴 GitHub 仓库链接（例如 https://github.com/Chengeeker/forkedg）或 owner/repo。'
        }
        $路径段 = @($uri.AbsolutePath.Trim('/') -split '/')
        if ($路径段.Count -lt 2) { throw 'GitHub 链接中没有识别到用户名和仓库名。' }
        $Owner = [Uri]::UnescapeDataString($路径段[0])
        $Repo = [Uri]::UnescapeDataString($路径段[1]) -replace '(?i)\.git$', ''
        $仓库 = "$Owner/$Repo"
    }
    if ($仓库 -notmatch '^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$') {
        throw '仓库格式不正确，请粘贴 GitHub 仓库链接（例如 https://github.com/Chengeeker/forkedg）或 owner/repo。'
    }
    return $仓库
}

function 查找KV名称($状态, [string]$名称) {
    $匹配 = @()
    for ($页 = 1; $页 -le 100; $页++) {
        $列表 = @(调用CF接口 $状态 GET "/accounts/$($状态.account)/storage/kv/namespaces?page=$页&per_page=100")
        $匹配 += @($列表 | Where-Object { $_.title -ceq $名称 })
        if ($列表.Count -lt 100) { break }
        if ($页 -eq 100) { throw 'KV 列表超出检查范围，已停止。' }
    }
    if ($匹配.Count -gt 1) { throw '原 KV 名称不唯一，已停止。' }
    if ($匹配.Count -eq 1) { return $匹配[0].id }
    return $null
}

function KV缺失恢复说明 {
    return @(
        '如果旧 KV 已删除且已创建新 KV，请先记录需要恢复的 Pages 环境变量和自定义域名。'
        '然后在 Cloudflare Workers & Pages 中手动删除这个 Pages 项目，只删除 Pages 项目并保留新 KV；有自定义域名时先解除项目关联。'
        '重新运行脚本选择 1，使用相同项目名并填写新 KV 命名空间 ID。新项目不会自动恢复旧环境变量或域名；已删除 KV 的数据无法由脚本恢复。'
    ) -join [Environment]::NewLine
}

function 输入首次部署计划($状态) {
    Write-Host '粘贴 GitHub 仓库链接或 owner/repo；必须已在 Cloudflare 的 GitHub 授权中允许访问。'
    $仓库输入 = (读取部署输入 'GitHub 仓库链接或 owner/repo（例如 https://github.com/Chengeeker/forkedg）').Trim()
    $仓库 = 解析GitHub仓库地址 $仓库输入
    Write-Host "已识别 GitHub 仓库：$仓库"
    $分支 = (读取部署输入 '部署分支（回车使用 main）').Trim()
    if (-not $分支) { $分支 = 'main' }
    if ($分支 -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$' -or $分支.Contains('..')) { throw '分支格式不正确，请填写例如 main。' }
    $密码 = 转为明文 (读取部署输入 '设置后台 ADMIN 密码（建议使用长密码，输入隐藏）' -密文)
    $确认密码 = 转为明文 (读取部署输入 '再次输入后台密码' -密文)
    if ([string]::IsNullOrEmpty($密码) -or $密码 -cne $确认密码) { throw '两次密码为空或不一致，尚未创建资源。' }
    Write-Host '已有 KV 数据可填原命名空间 ID；没有则直接回车，自动准备项目专用 KV。'
    $存储ID = (读取部署输入 '原 KV 命名空间 ID（可留空，不是名称 KV）').Trim()
    if ($存储ID -and $存储ID -notmatch '^[a-fA-F0-9]{32}$') { throw 'KV ID 格式不正确，应为 32 位十六进制 ID。' }
    $状态 | Add-Member -NotePropertyName kvId -NotePropertyValue $存储ID -Force
    $状态 | Add-Member -NotePropertyName kvTitle -NotePropertyValue "forkedg-$($状态.name)-production-KV" -Force
    $配置 = [pscustomobject]@{
        compatibility_date='2025-11-04'; build_image_major_version=3
        env_vars=[pscustomobject]@{ ADMIN=[pscustomobject]@{type='secret_text';value=$密码} }
        kv_namespaces=[pscustomobject]@{}
    }
    return [pscustomobject]@{
        name=$状态.name; production_branch=$分支
        build_config=[pscustomobject]@{build_command='node scripts/prepare-pages.cjs'; destination_dir='dist'; root_dir=''}
        source=[pscustomobject]@{type='github'; config=[pscustomobject]@{
            owner=$仓库.Split('/')[0]; repo_name=$仓库.Split('/')[1]; production_branch=$分支
            production_deployments_enabled=$true; preview_deployment_setting='none'
        }}
        deployment_configs=[pscustomobject]@{production=$配置}
    }
}

function 准备首次KV($状态, $状态路径) {
    $接口 = "/accounts/$($状态.account)/storage/kv/namespaces"
    if (-not $状态.kvId) {
        $状态.kvId = 查找KV名称 $状态 $状态.kvTitle
        if (-not $状态.kvId) {
            # A lost creation response is recovered by the same title on the next run.
            $新存储 = 调用CF接口 $状态 POST $接口 @{title=$状态.kvTitle}
            $状态.kvId = $新存储.id
        }
    }
    if ($状态.kvId -notmatch '^[a-fA-F0-9]{32}$') { throw '未取得有效 KV ID；保留初始化记录，下次继续。' }
    $null = 调用CF接口 $状态 GET "$接口/$($状态.kvId)"
    $状态.plan.deployment_configs.production.kv_namespaces | Add-Member -NotePropertyName KV -NotePropertyValue ([pscustomobject]@{namespace_id=$状态.kvId}) -Force
    $状态.phase = 'creating'
    保存部署状态 $状态路径 $状态
}

function 补齐配置密钥($项目, $原计划, [switch]$刷新) {
    foreach ($环境 in @('production', 'preview')) {
        $配置 = $项目.deployment_configs.$环境
        foreach ($变量 in @($配置.env_vars.PSObject.Properties)) {
            if (-not $变量) { continue }
            if ($变量.Value.type -notin @('plain_text','secret_text')) { throw '发现未知环境变量类型，尚未删除项目。' }
            if ($变量.Value.type -eq 'plain_text' -and $null -eq $变量.Value.value) { throw '普通变量值无法读取，尚未删除项目。' }
            if ($变量.Value.type -ne 'secret_text') { continue }
            $已有 = $原计划.deployment_configs.$环境.env_vars.($变量.Name).value
            if ($刷新 -or [string]::IsNullOrEmpty($已有)) {
                Write-Host "请填写 $环境 环境中 $($变量.Name) 的原值；Cloudflare 的密钥无法可靠读回。"
                $已有 = 转为明文 (读取部署输入 '原密钥（输入隐藏，直接回车则停止）' -密文)
            }
            if ([string]::IsNullOrEmpty($已有)) { throw '缺少可恢复的密钥，尚未删除项目。' }
            $变量.Value | Add-Member -NotePropertyName value -NotePropertyValue $已有 -Force
        }
    }
}

function 检查原KV($状态, $项目) {
    if (-not $项目.deployment_configs.production) { throw '缺少生产环境配置，尚未删除项目。' }
    $已检查 = @{}
    foreach ($环境 in @('production', 'preview')) {
        $配置 = $项目.deployment_configs.$环境
        if (-not $配置) { continue }
        $命名空间列表 = @()
        foreach ($绑定 in @($配置.kv_namespaces.PSObject.Properties)) {
            if (-not $绑定) { continue }
            if (-not $绑定.Value.namespace_id) { throw "$环境 的 KV 绑定 $($绑定.Name) 缺少 namespace_id，尚未删除项目。" }
            $命名空间列表 += $绑定.Value.namespace_id
        }
        $变量 = $配置.env_vars
        if (-not $配置.kv_namespaces.KV) {
            $存储账号 = [string]$变量.CLOUDFLARE_ACCOUNT_ID.value
            $存储ID = [string]$变量.KV_NAMESPACE_ID.value
            $存储名称 = [string]$变量.KV_NAMESPACE_NAME.value
            if ($环境 -eq 'production' -or $存储ID -or $存储名称) {
                if ($存储账号 -ne $状态.account) { throw "$环境 的 KV 账号缺失或不同，本脚本只支持同账号恢复。" }
                if ([string]::IsNullOrEmpty($变量.CLOUDFLARE_API_TOKEN.value)) { throw "$环境 缺少运行时 KV Token，尚未删除项目。" }
                if (-not $存储ID) {
                    if (-not $存储名称) { throw "$环境 未配置原 KV，不能保证保留数据，尚未删除项目。" }
                    $存储ID = 查找KV名称 $状态 $存储名称
                    if (-not $存储ID) { throw "$环境 的原 KV 名称不存在，尚未删除项目。`n$(KV缺失恢复说明)" }
                    # Pin the resolved ID so a later rename cannot silently select empty storage.
                    $变量 | Add-Member -NotePropertyName KV_NAMESPACE_ID -NotePropertyValue ([pscustomobject]@{type='plain_text'; value=$存储ID}) -Force
                }
                $命名空间列表 += $存储ID
            }
        }
        foreach ($命名空间 in $命名空间列表) {
            if ($命名空间 -notmatch '^[a-fA-F0-9]{32}$') { throw "$环境 的 KV ID 格式不正确，应为 32 位十六进制命名空间 ID；尚未删除项目。" }
            if (-not $已检查.ContainsKey($命名空间)) {
                $null = 调用CF接口 $状态 GET "/accounts/$($状态.account)/storage/kv/namespaces/$命名空间"
                $已检查[$命名空间] = $true
            }
        }
    }
    return @($已检查.Keys)
}

function 生成重建计划($项目) {
    if ($项目.source.type -ne 'github' -or -not $项目.source.config.repo_name -or -not $项目.production_branch) {
        throw '当前脚本仅支持已关联 GitHub 的 Pages 项目，尚未删除项目。'
    }
    # Only configurations documented by the create API are copied. Unknown bindings stop deletion.
    $允许配置 = @('env_vars','kv_namespaces','compatibility_date','compatibility_flags','always_use_latest_compatibility_date','build_image_major_version','fail_open','usage_model','limits','placement')
    foreach ($环境 in @('production', 'preview')) {
        if (-not $项目.deployment_configs.$环境) { continue }
        foreach ($字段 in @($项目.deployment_configs.$环境.PSObject.Properties)) {
            if ($null -eq $字段.Value) { $项目.deployment_configs.$环境.PSObject.Properties.Remove($字段.Name); continue }
            if ($字段.Name -in $允许配置) { continue }
            if ($null -ne $字段.Value -and ($字段.Value | ConvertTo-Json -Compress) -notin @('{}','[]','""','false')) {
                throw "发现未支持的项目配置 $环境/$($字段.Name)，尚未删除项目。"
            }
            $项目.deployment_configs.$环境.PSObject.Properties.Remove($字段.Name)
        }
    }
    return [pscustomobject]@{
        name=$项目.name; production_branch=$项目.production_branch; source=$项目.source
        build_config=$项目.build_config; deployment_configs=$项目.deployment_configs
    }
}

function 等待部署完成($状态, $状态路径) {
    $接口 = "/accounts/$($状态.account)/pages/projects/$($状态.name)"
    if (-not $状态.deploymentId) {
        # Recover a deployment already started by project creation or a timed-out POST.
        $部署列表 = @(调用CF接口 $状态 GET "$接口/deployments?per_page=20")
        $部署 = $部署列表 | Where-Object { $_.environment -eq 'production' } | Select-Object -First 1
        if (-not $部署) { $部署 = 调用CF接口 $状态 POST "$接口/deployments" $状态.plan.production_branch -表单 }
        if (-not $部署.id) { throw '未取得部署 ID；恢复记录已保存。' }
        $状态.deploymentId = $部署.id
        保存部署状态 $状态路径 $状态
    }
    $截止时间 = [DateTime]::UtcNow.AddMinutes(15)
    do {
        $部署 = 调用CF接口 $状态 GET "$接口/deployments/$($状态.deploymentId)"
        $阶段 = $部署.latest_stage
        Write-Host "部署状态：$($阶段.name) / $($阶段.status)"
        if ($阶段.status -in @('failure','canceled','skipped') -or $部署.is_skipped) {
            $状态.phase = 'failed'
            保存部署状态 $状态路径 $状态
            throw '构建未成功。请在 Pages 查看日志并修复 GitHub 代码/配置；再次运行会重新展示删除重建确认。'
        }
        if ($阶段.name -eq 'deploy' -and $阶段.status -eq 'success') { return }
        Start-Sleep -Seconds 8
    } while ([DateTime]::UtcNow -lt $截止时间)
    throw '等待部署超过 15 分钟，尚未确认成功；再次运行将继续检查，不会再次删除项目。'
}

function 执行重建($状态, $状态路径) {
    $接口 = "/accounts/$($状态.account)/pages/projects/$($状态.name)"
    $当前 = 获取现有项目 $状态
    if ($状态.phase -eq 'initializing') {
        if ($当前) { throw "首次部署发现同名项目已存在，正常更新请使用再次部署；不会自动删除。若再次部署提示旧 KV 已不存在，请按下列步骤重新创建项目：`n$(KV缺失恢复说明)" }
        准备首次KV $状态 $状态路径
    }
    if ($状态.phase -eq 'prepared') {
        if ($当前 -and $当前.id -ne $状态.oldId) { throw '同名项目 ID 已变化，停止删除。' }
        if ($当前) {
            $当前域名 = @()
            foreach ($关联 in @(调用CF接口 $状态 GET "$接口/domains")) {
                if (-not $关联) { continue }
                if (-not $关联.name) { throw '自定义域名列表格式异常，停止删除。' }
                $当前域名 += [string]$关联.name
            }
            # Keep already detached names in the backup when resuming a partial attempt.
            $状态.domains = @((@($状态.domains) + $当前域名) | Where-Object { $_ } | Sort-Object -Unique)
            foreach ($域名 in $状态.domains) { 检查删除范围 $状态 "$接口/domains/$([Uri]::EscapeDataString($域名))" }
            保存部署状态 $状态路径 $状态
            foreach ($域名 in $当前域名) {
                $当前 = 获取现有项目 $状态
                if (-not $当前 -or $当前.id -ne $状态.oldId) { throw '同名项目 ID 已变化，停止解除域名关联。' }
                Write-Host "暂时解除自定义域名关联：$域名（重建后恢复）"
                $null = 调用CF接口 $状态 DELETE "$接口/domains/$([Uri]::EscapeDataString($域名))"
            }
            $当前 = 获取现有项目 $状态
            if ($当前 -and $当前.id -ne $状态.oldId) { throw '同名项目 ID 已变化，停止删除。' }
            if ($当前) { $null = 调用CF接口 $状态 DELETE $接口 }
        }
        $状态.phase = 'deleted'
        保存部署状态 $状态路径 $状态
        $当前 = $null
    }
    if ($状态.phase -in @('deleted','creating')) {
        if ($当前) {
            if ($当前.id -eq $状态.oldId -or $当前.source.config.repo_name -cne $状态.plan.source.config.repo_name -or $当前.source.config.owner -cne $状态.plan.source.config.owner) {
                throw '同名项目与待恢复的新项目不匹配，停止，不删除它。'
            }
            Write-Host "发现可能因上次响应丢失而未记录的新项目 ID：$($当前.id)"
            if ((读取部署输入 '请在控制台核对后输入该新项目 ID 以继续恢复；其他输入停止') -cne $当前.id) { throw '尚未确认恢复目标，停止。' }
            $新项目 = $当前
        } else { $新项目 = 调用CF接口 $状态 POST "/accounts/$($状态.account)/pages/projects" $状态.plan }
        if (-not $新项目.id) { throw '未取得新项目 ID，停止。' }
        $状态.newId = $新项目.id
        $状态.phase = 'created'
        保存部署状态 $状态路径 $状态
    }
    $当前 = 获取现有项目 $状态
    if ($当前.id -ne $状态.newId) { throw '重建后的项目 ID 不匹配，停止恢复。' }
    foreach ($环境 in @('production','preview')) {
        $期望 = $状态.plan.deployment_configs.$环境
        if (-not $期望) { continue }
        foreach ($绑定 in @($期望.kv_namespaces.PSObject.Properties)) {
            if (-not $绑定) { continue }
            if ($当前.deployment_configs.$环境.kv_namespaces.($绑定.Name).namespace_id -ne $绑定.Value.namespace_id) { throw '重建后的 KV 绑定不一致，停止。' }
        }
        foreach ($变量 in @($期望.env_vars.PSObject.Properties)) {
            if (-not $变量) { continue }
            $实际 = $当前.deployment_configs.$环境.env_vars.($变量.Name)
            if (-not $实际 -or $实际.type -ne $变量.Value.type -or ($变量.Value.type -eq 'plain_text' -and $实际.value -cne $变量.Value.value)) { throw "重建后的 $环境 环境变量不一致，停止。" }
        }
    }
    foreach ($域名 in $状态.domains) {
        if ($域名 -notin $当前.domains) { $null = 调用CF接口 $状态 POST "$接口/domains" @{name=$域名} }
    }
    等待部署完成 $状态 $状态路径
    $状态.phase = 'complete'
    保存部署状态 $状态路径 $状态
    Write-Host "部署完成：https://$($当前.subdomain)/admin"
    if ($状态.domains.Count) { Write-Host '已恢复自定义域名关联；证书/DNS 生效状态请在 Pages 自定义域中查看。' }
}

function 启动重建程序 {
    if ($env:OS -ne 'Windows_NT') { throw '此入口仅支持 Windows。' }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $目录 = Join-Path $env:LOCALAPPDATA 'forkedgetunnel\PagesRedeploy'
    $null = New-Item -ItemType Directory -Path $目录 -Force
    $状态路径 = Join-Path $目录 'state.clixml'
    $状态 = $null
    if (Test-Path -LiteralPath $状态路径) {
        $状态 = 读取部署状态 $状态路径
        if ($RefreshToken) {
            $新令牌 = 转为明文 (读取部署输入 '新的部署 API Token（输入隐藏）' -密文)
            if ($新令牌 -notmatch '^[A-Za-z0-9_-]{20,256}$') { throw '新 Token 格式不正确，原备份未改动。' }
            $状态.token = $新令牌
            保存部署状态 $状态路径 $状态
        }
    }
    if ($状态) {
        if ($状态.phase -notin @('new','initializing','creating','prepared','deleted','created','complete','failed') -or ($状态.plan -and $状态.plan.name -cne $状态.name)) { throw '恢复记录不一致，停止。' }
        if ($状态.phase -notin @('new','complete','failed')) {
            if ($RefreshSecrets) { throw '存在未完成部署，请先用普通入口恢复；不要在恢复中途替换配置密钥。' }
            Write-Host "发现未完成部署，继续恢复项目 $($状态.name)，不切换初次/再次模式。"
            执行重建 $状态 $状态路径
            return
        }
    }
    $方式 = 选择部署方式
    $名称 = if ($方式 -eq '2') { 输入项目名称 $状态.name } else { 输入项目名称 'forkedg' }
    $原状态 = $状态
    $账号 = if ($原状态) { $原状态.account } else { (读取部署输入 'Cloudflare Account ID（账号 ID，不是邮箱）').Trim() }
    if ($原状态) { $令牌 = $原状态.token } else {
        Write-Host '部署 Token 权限：Cloudflare Pages 编辑；KV 初次创建选编辑，再次部署选读取。'
        Write-Host '账号令牌或个人令牌均可，授权范围须包含上面的 Account ID；不是 Page Rules 权限。'
        $令牌 = 转为明文 (读取部署输入 '粘贴部署 API Token 完整值（输入隐藏）' -密文)
    }
    $状态 = [pscustomobject]@{
        account=$账号; name=$名称; token=$令牌; phase='new'
        oldId=$null; newId=$null; deploymentId=$null; plan=$null; domains=@()
    }
    if ($原状态 -and $原状态.name -ceq $名称) { $状态.plan = $原状态.plan }
    Write-Host "目标 Pages 项目：$($状态.name)"
    Write-Host '正在读取 Pages 项目配置并检查访问权限……'
    $项目 = 获取现有项目 $状态
    if ($方式 -eq '1') {
        if ($项目) { throw "同名项目已经存在，请重新运行选择 2（再次部署），或换一个新名称；原项目未改动。若旧 KV 已被删除且选项 2 提示命名空间不存在，请按下列步骤重新创建：`n$(KV缺失恢复说明)" }
        $状态.plan = 输入首次部署计划 $状态
        Write-Host "将创建 $名称，部署 $($状态.plan.source.config.owner)/$($状态.plan.source.config.repo_name) 的 $($状态.plan.production_branch) 分支。"
        Write-Host "KV：$(if ($状态.kvId) { $状态.kvId } else { $状态.kvTitle + '（存在则复用，否则创建）' })"
        if ((读取部署输入 '确认创建请输入项目名；其他输入取消') -cne $名称) { Write-Host '已取消，尚未创建资源。'; return }
        if (Test-Path -LiteralPath $状态路径) { Copy-Item -LiteralPath $状态路径 -Destination (Join-Path $目录 ("backup-" + [DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff') + '.clixml')) }
        $状态.phase = 'initializing'
        保存部署状态 $状态路径 $状态
    } else {
        if (-not $项目) { throw '找不到这个项目。新项目请重新运行选择 1（初次部署）；已有项目请检查账号和项目名。' }
        补齐配置密钥 $项目 $状态.plan -刷新:$RefreshSecrets
        $存储列表 = 检查原KV $状态 $项目
        $计划 = 生成重建计划 $项目
        Write-Host "GitHub 来源：$($计划.source.config.owner)/$($计划.source.config.repo_name)，分支：$($计划.production_branch)"
        Write-Host "保留 KV：$($存储列表 -join ', ')"
        Write-Host '即将删除并重建同名 Pages 项目。期间服务中断，旧部署历史和部署挂钩不会保留。'
        Write-Host '自定义域名会先解除关联，重建后恢复；不调用 DNS 记录修改接口，证书可能需要等待重新签发。'
        Write-Host '恢复范围为下述 Git 构建、环境变量、KV 与域名关联；Access 等项目外策略需另行核对。'
        $确认名称 = 读取部署输入 "确认删除并重建 $($状态.name)（直接回车确认；输入其他内容取消）"
        if ($确认名称 -ceq '') { $确认名称 = $状态.name }
        if ($确认名称 -cne $状态.name) { Write-Host '已取消，原项目未删除。'; return }
        $状态.plan = $计划; $状态.domains = @($项目.domains | Where-Object { $_ -notlike '*.pages.dev' })
        $状态.oldId = $项目.id; $状态.newId = $null; $状态.deploymentId = $null; $状态.phase = 'prepared'
        保存部署状态 $状态路径 $状态
        Copy-Item -LiteralPath $状态路径 -Destination (Join-Path $目录 ("backup-" + [DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff') + '.clixml'))
    }
    执行重建 $状态 $状态路径
}

if ($MyInvocation.InvocationName -ne '.') {
    $锁 = [Threading.Mutex]::new($false, 'Local\forkedgetunnel-pages-redeploy')
    $已加锁 = $false
    try {
        try { $已加锁 = $锁.WaitOne(0) } catch [Threading.AbandonedMutexException] { $已加锁 = $true }
        if (-not $已加锁) { throw '已有部署程序正在运行。' }
        启动重建程序
    } catch {
        Write-Host "操作停止：$($_.Exception.Message)" -ForegroundColor Red
        exit 1
    } finally { if ($已加锁) { $锁.ReleaseMutex() }; $锁.Dispose() }
}
