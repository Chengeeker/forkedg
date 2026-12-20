# forkedg Windows 桌面版

桌面应用负责管理和生成配置。手机使用已下载的配置直接连接 Cloudflare。默认云端只负责转发。启用「域名 HTTPS」后，电脑关机时手机也能从自己的 Pages 域名下载上次同步的订阅。登录、管理、日志查询和订阅生成始终留在本机。

**与 CMD 版的区别在于管理面板运行在哪里。** 旧版 CMD 脚本把带管理后台的网页版部署到 Cloudflare。新版在 Windows 上管理配置，配套 Pages 包没有云端管理后台。升级桌面程序无需运行 CMD 或重建站点。

[下载 Windows x64 客户端](https://github.com/Chengeeker/forkedg/releases/download/desktop-v1.2.4/forkedg-windows-x64.zip) · [下载配套 Pages 包](https://github.com/Chengeeker/forkedg/releases/download/desktop-v1.2.4/forkedg-forward-pages.zip) · [SHA-256 校验值](https://github.com/Chengeeker/forkedg/releases/download/desktop-v1.2.4/SHA256SUMS.txt)

## Windows 桌面窗口打不开时

如果这台电脑已有桌面配置，先退出原生窗口，双击解压目录中的 `forkedg-browser.exe`。它用默认浏览器打开同一面板，重复双击会复用本机服务。程序需要安装在 Program Files 的 PowerShell 7 和带 OpenJS Foundation 有效签名的 Node.js 24 或更高版本。启动参数为 `-PortableTemp -SystemNode`。

入口会核对随包启动脚本的内容。可将入口单独放在名为 `Windows-x64` 的完整程序目录旁边，更新时请使用同一版本的入口与脚本。无需放宽系统安全设置。

如需手动选择运行环境，可在 `forkedg.exe` 所在目录用 PowerShell 7 运行以下命令。

```powershell
pwsh.exe -NoProfile -File .\resources\app\desktop\start-browser.ps1
```

- 继续使用原 Windows 账户、站点和管理密码。兼容入口只支持已有的 Windows 加密配置，无法读取时会停止。两个入口共用数据，请勿同时运行。
- 启动时会用一条不匹配任何记录的更新语句检查数据库写权限。如果提示「本机数据库只读」，且已在 Program Files 安装由 OpenJS Foundation 签名的 Node.js 24 或更高版本，可以在命令末尾添加 `-SystemNode`。此模式使用系统 Node.js 打开同一份加密数据库。局域网订阅仍由原 `forkedg.exe` 监听，无需为 Node.js 新增入站规则。
- 管理页只监听本机回环地址。每次运行命令会生成两分钟内有效的一次性链接，并由默认浏览器打开。再次运行会复用现有服务。不要转发或收藏启动链接。
- 登录后自动提供局域网订阅。请保持面板标签页打开。浏览器关闭或冻结标签页后，如果连续 30 分钟收不到管理页请求，服务会自动退出。订阅请求不会延长这个时间。
- 如果转换器在系统临时目录中无法生成文件，可在启动命令末尾添加 `-PortableTemp`。兼容版会在本地 NTFS 安装目录内建立仅当前用户可访问的临时目录，退出时清理空目录。请勿将运行中的程序目录打包或同步给他人。
- 「局域网」使用电脑网卡的 IPv4 地址。其他设备通过局域网访问这台电脑，请保留链接里的电脑地址。仅本机链接只在运行服务的电脑上有效。
- 需要立即退出时，在「桌面管理」点击「停止兼容版」。本地和局域网订阅会一起停止。已同步的域名订阅不受影响。

## 已有 Pages 项目，改用域名订阅

1. 完整退出旧版，打开新版 Windows 应用。已有本地配置直接登录。若旧站点的设置仅保存在 KV 中，先按下节导入。不要为已有节点重新生成 UUID。
2. 打开「节点与订阅 → 域名 HTTPS」，查看「订阅域名」。它就是当前配置在「桌面管理」里的「转发地址」。在 Cloudflare「Workers 和 Pages」中打开部署 forkedg 的 Pages 项目。
   - **默认域名**（如 `demo.pages.dev`）直接使用项目自带的[生产地址](https://developers.cloudflare.com/pages/get-started/direct-upload/)，继续第 3 步。请避免使用带分支名或部署编号的[预览地址](https://developers.cloudflare.com/pages/configuration/preview-deployments/)。
   - **自定义域名**（如 `edge.example.com`）在项目的「自定义域」中查看。已生效可继续第 3 步。尚未添加时，点击「设置自定义域」，输入完整的订阅域名，按提示确认 DNS 记录。若子域名使用外部 DNS，请按 [Pages 指引](https://developers.cloudflare.com/pages/configuration/custom-domains/) 在 DNS 服务商处添加指向项目生产地址的 CNAME。等待域名生效后再继续。
3. 在「域名 HTTPS」展开「首次配置 Cloudflare Pages」，点击「复制 SUB_KEY」。这是当前配置专用的密钥。请勿用 Cloudflare API 令牌或 UUID 代替。
4. 在 Pages 项目的「设置 → 变量和机密」选择生产环境，保留与桌面端一致的 `UUID`，新增机密 `SUB_KEY`，粘贴刚才复制的值。两个值都不要公开。
5. 在「存储和数据库 → Workers KV」创建一个命名空间，或使用已有的一个。回到 Pages 项目，在「设置 → 绑定 → 添加 → KV 命名空间」中填写变量名 `SUB_KV`，选中该命名空间并保存。这是 [KV 绑定](https://developers.cloudflare.com/pages/functions/bindings/)，不要把命名空间 ID 填进文本变量。
6. 在现有直接上传型 Pages 项目的「部署 → 创建部署」选择生产环境，上传新版 `forkedg-forward-pages.zip`，等待部署成功。压缩包根目录只有 `_worker.js`。如果站点连接的是 Git 仓库，请使用该项目支持的部署方式，保留原项目及 KV。只改变量而不更新旧代码，无法使用同步接口。
7. 回到 Windows 的「域名 HTTPS」，确认已保存节点，点「同步到云端」。首次同步完成后，在 Clash / Mihomo 或 sing-box 对应行点「复制订阅」或「二维码」。手机客户端使用「从 URL 添加」或扫码。域名订阅不依赖电脑在线。
8. 以后修改节点时，依次点「保存节点 → 同步到云端」，然后在手机客户端更新原订阅。若只保存到本机，手机仍会看到上一份云端内容。不同地区可能短暂读到 [KV 的缓存版本](https://developers.cloudflare.com/kv/api/read-key-value-pairs/)，请稍等一分钟后刷新。

同一域名只保留最后一次成功写入的整份订阅，键名为 `forkedg:subscription:v1:<域名>`。Clash、sing-box、Base64 以及开启后的家宽配置在本机生成，总包上限 8 MiB。上传前用 AES-GCM 加密，Pages 验证并解密后经 HTTPS 返回所需格式。域名链接含只读令牌，获得链接的人能下载含凭据的配置。若要停用全部域名订阅，可移除 `SUB_KEY` 和 `SUB_KV` 并重新部署。既有本地文件仍可用。更换 UUID、密钥或域名后需重新同步并导入新链接。

## 可选，从旧 KV 导入

打开「桌面管理 → 添加配置 → 从 KV 导入」。填写新的配置名称、本地管理密码、Cloudflare 账户 ID、旧 KV 命名空间 ID 和该账户具有 [Workers KV Storage Read 权限](https://developers.cloudflare.com/api/kv/keys/methods/get/) 的临时令牌。域名和 UUID 留空时沿用原值，若旧值缺失或已更换则在这里填入当前值。点击「读取 KV 并导入」，核对节点后再同步。

本次操作只读取 `config.json` 和可选的 `ADD.txt`，另存为新的本地配置。不会覆盖当前配置或写入旧 KV，不导入日志、通知或用量凭据。令牌只用于此次读取，导入后可在 Cloudflare 撤销。原命名空间或配置已删除时，请改用「从文件导入」或「恢复备份」。

## 需要的文件

首次使用 Pages 时，下载上方两个 ZIP。已有能正常转发的配套站点，只更新客户端即可。

| 下载包 | 用途 |
| --- | --- |
| `forkedg-windows-x64.zip` | 完整解压，保留 `resources` 和 DLL，进入 `forkedg` 目录双击 `forkedg.exe` |
| `forkedg-forward-pages.zip` | 直接上传到 Pages，压缩包根目录仅含 `_worker.js` |

桌面应用为便携版，未使用 Windows 代码签名证书。原生窗口自带运行环境，无需另装 Node.js 或数据库服务。浏览器兼容入口的运行要求见上文。

如果自行部署普通 Worker，可使用源码构建提供的 `forkedg-forward-worker`，其中包含 `standalone.mjs`、`wrangler.toml` 和许可证。Pages 和普通 Worker 选一种即可。

## 从空白站点开始

1. 在 Cloudflare 中选择自己的 Worker 名称和域名。新建时可先保留平台默认示例页面，记录实际分配的 HTTPS 域名。已有用户请保留原 UUID 和域名，避免影响已导入的节点。
2. 在应用中打开「桌面管理 → 添加配置」，填写配置名称、实际域名和本地管理密码。新建站点保留「为新站点生成 UUID」。已经有 UUID 时取消勾选并输入原值。管理密码只用于解锁本机配置。
3. 登录后，在「桌面管理」复制 UUID。在对应 Cloudflare 项目中添加名为 `UUID` 的密钥，值为刚复制的 UUID。此版本要求显式设置 UUID v4。不要把它写进仓库、公开截图或聊天记录。
4. 普通 Worker 使用解压后的 `standalone.mjs`。如使用 Wrangler，先将解压目录中 `wrangler.toml` 的 name 改成已确认的项目名，在该目录用 `wrangler deploy --no-bundle --config wrangler.toml` 上传。Pages 使用专用 ZIP，设置密钥后重新部署。仅使用转发时只需 UUID。需要域名订阅时按上文配置 SUB_KEY 和 SUB_KV。仓库根目录的旧配置和重建脚本仍属于网页版。
5. 登录后展开「节点与订阅」，选择本机、局域网或已同步的域名订阅。也可以直接导出文件。单节点二维码只导入当前节点。
6. 手机首次更新成功后保存到客户端，关闭电脑，使用移动网络断开并重新连接。确认能正常访问后再停用旧配置。

## 只在本机或同一局域网更新

1. **保存节点**。在「优选订阅生成」里编辑地址，点击「保存节点」。看到「节点已保存」就表示本地保存成功。点击下方的「查看订阅链接与二维码」可直接回到订阅区。
2. **首次添加**。在「节点与订阅」中选择 Clash / Mihomo 或 sing-box 对应的一行。使用链接导入时，客户端应选择远程订阅或从 URL 添加配置。曾经只导入文件的客户端需要先添加一次链接，原文件不会自动转换为订阅。
   - 「本机」地址以 `http://127.0.0.1:13337/` 开头，仅供运行面板的电脑使用。
   - 登录后，应用自动选择一张局域网网卡提供只读订阅。选择「局域网」，同网段的多台设备可扫描对应格式的二维码，或复制同一链接。电脑可用网线连接路由器，手机可连该路由器的 Wi-Fi。多个网卡可用时，可直接切换到与设备同网段的网卡。
3. **以后更新**。保存修改后，在客户端找到原订阅，点「刷新」或「更新订阅」。电脑开机、面板保持登录且电脑地址不变时，无需重新复制。切换站点、退出登录、会话到期或退出应用都会停止本机和局域网订阅。
4. **离线使用**。电脑关机后，手机可继续使用客户端已保存的有效配置，无法从电脑更新。若此时无法连接，先核对客户端是否保留上一次成功更新的节点，再检查实际域名、UUID 和云端可用性。

局域网链接含只读令牌，传输使用明文 HTTP。请仅在可信网络登录，不要公开链接、二维码或下载的文件。客户端若不支持局域网 HTTP 订阅，可用域名 HTTPS，或导出 YAML、JSON 文件。

### 局域网订阅连不上时

- 应用会排除常见的 VPN 和虚拟网卡，登录期间每 15 秒检查一次地址。电脑换网后可点「刷新网卡」。若电脑地址改变，使用新链接，并核对防火墙的本机地址和来源网段。
- 手机开启 VPN 时，检查其客户端是否允许访问本地网络。以实际 Wi-Fi 地址判断网段。若 VPN 强制代理或拦截局域网，电脑端无法替客户端选路，可改用已同步的域名 HTTPS 订阅。
- 检查访客网络或路由器的设备隔离设置。Windows 入站规则应限定为 `forkedg.exe`、对应网卡及本机地址、当前可信子网和 TCP 13337。无需开放管理端口。

## 为已有单文件 Worker 制作桌面配套包

常规部署直接使用上方的 `forkedg-forward-pages.zip`。如需沿用本地单文件 Worker 的传输实现，Windows desktop 工作流另提供 `forkedg-pages-adapter`。它只适用于本项目已核对的、以 `export {ag as default}` 导出可写处理对象的模块。请勿单独部署适配文件。

1. 下载同一提交的适配包，解压出 `desktop-ag.js`。从该工作流的适配步骤取 `[adapter sha256]` 后的校验值。
2. 在仓库根目录用 PowerShell 7 执行以下命令。输出文件应为新文件。脚本将原模块和预编译的适配文件依次写入 ZIP 根目录的单个 `_worker.js`，不改源文件。

```powershell
./desktop/pack-pages.ps1 -Worker ./_worker.js -Adapter ./desktop-ag.js -AdapterHash '替换为校验值' -OutputZip ./desktop-pages.zip
```

3. 部署前把 ZIP 中的文件单独解压为 `worker-test.mjs`，将环境变量 `STANDALONE_FILE` 设为它的绝对路径，执行 `node --test tests/desktop-offline.test.cjs tests/desktop-cloud-pages.test.cjs tests/desktop-cloud-sync.test.cjs`。确认传输、订阅同步和管理页面隔离均通过。

此包保持桌面版的绑定和访问范围。传输需要有效的 UUID，域名订阅另需 SUB_KEY 和 SUB_KV。云端不开放网页登录和管理，不读取旧版管理 KV。若要使用原版网页管理，请单独按完整站点的部署方式操作。

## 本地数据和迁移

- 应用使用 Windows 当前用户的 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 加密配置和 KV 内容，保存在应用用户数据目录的 `profiles.sqlite`。Windows 账户是本机保护边界。退出应用会清除登录会话，站点之间独立登录。更换电脑或 Windows 账户请用加密备份迁移。
- 在桌面管理中可以切换站点、修改名称或密码、导出 .fkg 加密备份。备份包括原管理密码、UUID、密钥和日志，请单独保管备份口令。恢复时用一个新配置名，随后用原管理密码登录。
- 「从文件导入」接受包含 HOST 和 UUID 的 config.json，或包含 config.json 的 KV 原始字符串映射。单独导入 config.json 时没有独立保存的 ADD.txt、日志和完整的 API 凭据。脱敏的 Telegram 或 Cloudflare 凭据需重新填写。旧站点若设置了多个 HOST，请复查主机名列表。
- 桌面管理使用窗口内部的虚拟 HTTPS 来源。管理和登录接口不监听局域网端口。登录后，只读订阅在本机回环地址和一张可用的局域网网卡上监听 13337 端口，校验客户端网段和链接令牌。转换过程另用短时随机回环路径，Windows 优选工具由你点击后在 127.0.0.1:13336 启动。若端口已占用，应用不会接管它。
- 面板读取本地模板、二维码和地图组件。IP 数据、地图瓦片、外部规则、云端用量、通知和用户选择的外部数据源仍需要网络。诊断体现电脑所在网络。日志记录本地管理操作，关机期间的云端请求不会回写本机。
- [本地格式转换的支持范围](https://github.com/Chengeeker/forkedg/blob/main/desktop/converter/README.md) 包括 Clash、sing-box、Surge 等。原 SUBAPI 地址只保留供迁移，不将私有订阅交给线上转换器。仅处理支持的声明式规则。默认规则无法下载时会使用简化规则。转换器固定展开规则，不能单独切换 XUDP。请按具体客户端验证导入结果。

## 维护与回退

从[项目首页](https://github.com/Chengeeker/forkedg#readme)下载新版客户端，完整解压到新目录。保留上一个目录、配置备份及云端上一版本，先在新目录验收。回退时关闭新版后启动原目录的程序。云端和本机可分开回退，回退时仍需保持相同的 UUID 与域名。

桌面应用源代码按仓库 GPL-2.0 许可证提供。包内包含独立的 CFData-WEB 和 subconverter 组件及其许可、版本和对应源代码。

## 应用信息

在桌面管理首页可依次使用「检查更新」「开放源代码许可」「隐私政策」「关于应用」。桌面程序与浏览器入口使用同一套页面。打开「检查更新」时，程序按记住的通道查询一次 GitHub Releases 的 `desktop-v` 系列版本。切换正式版或预发行版只保存选择，点弹窗里的「检查更新」即可重新查询。发现新版后可以通过浏览器下载匹配的 Windows ZIP。没有匹配的文件时，可前往对应发行页。许可和隐私政策随程序提供。
