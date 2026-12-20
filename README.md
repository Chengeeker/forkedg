<!--
forkedg is a modified fork of the upstream edgetunnel project.
Upstream source: https://github.com/cmliu/edgetunnel
Fork modifications and additions by Chengeeker, 2026-09-30.
The Worker and web source use GNU GPL version 2; see LICENSE.
The independent local-cfdata launcher uses GPL-3.0-or-later; see its LICENSE.
-->

# forkedg

**在 Windows 上管理节点和订阅，用 Cloudflare Pages 或 Workers 转发连接。** 手机导入配置后直接连接云端，电脑可以关机。需要在外出时刷新订阅，可以把生成好的配置手动同步到自己的域名。

## 下载 v1.2.4

| 直接下载 | 使用方法 |
| --- | --- |
| **[Windows x64 客户端 v1.2.4](https://github.com/Chengeeker/forkedg/releases/download/desktop-v1.2.4/forkedg-windows-x64.zip)** | 完整解压，进入 `forkedg` 文件夹，双击 `forkedg.exe` |
| **[Cloudflare Pages 配套包 v1.2.4](https://github.com/Chengeeker/forkedg/releases/download/desktop-v1.2.4/forkedg-forward-pages.zip)** | 保留 ZIP，直接上传至 Pages。压缩包根目录只有 `_worker.js` |

当前 Pages 配套包沿用 [1.2.1](https://github.com/Chengeeker/forkedg/releases/tag/desktop-v1.2.1) 的完整适配版，Pages ZIP 的 SHA-256 与该版一致。使用该版本的站点只需更新 Windows 客户端。

首次使用 Pages 请下载两个包。如需更新站点，请将上表的 Pages ZIP 部署到原项目，保留原域名和 `UUID`。使用域名订阅时，保留 `SUB_KEY` 和 `SUB_KV` 绑定。

[版本说明](https://github.com/Chengeeker/forkedg/releases/tag/desktop-v1.2.4) · [SHA-256 校验值](https://github.com/Chengeeker/forkedg/releases/download/desktop-v1.2.4/SHA256SUMS.txt) · [接入已有站点](#existing-site) · [新建 Pages 站点](#new-pages) · [手机导入](#subscribe) · [常见问题](#troubleshooting)

## 和 CMD 版有什么区别

**核心区别是管理面板在哪里运行、配置在哪里保存。**

- **新版 Windows 客户端**在电脑上管理站点、保存配置和生成订阅。配套 Pages 默认只负责转发。需要关机后刷新订阅时，可以手动同步一份订阅到云端。
- **[旧版 CMD 部署工具](docs/pages-redeploy.md)** 负责把网页版部署到 Cloudflare。部署完成后，在云端 `/admin` 管理站点，配置保存在云端 KV，日常使用无需运行脚本。

两种方式下，手机都可以在电脑关机后使用已下载的有效配置。仍需云端网页后台时，请保留原部署，避免用桌面配套包覆盖它。

## 先选订阅方式

| 使用场景 | 在「节点与订阅」中选择 | 客户端刷新时读取什么 |
| --- | --- | --- |
| 在运行面板的电脑上使用 | 本机 | 当前电脑上的配置，地址以 `http://127.0.0.1:13337/` 开头 |
| 手机、平板和电脑在同一局域网 | 局域网 | 当前电脑上的配置，同网设备可以共用链接 |
| 手机在外面，或电脑经常关机 | 域名 HTTPS | 云端最后一次成功同步的订阅 |

本机和局域网链接需要电脑在线且面板已登录才能刷新。域名链接可以独立刷新，但本地修改需要手动同步。

## 启动客户端

**桌面版**自带运行环境、CFData-WEB 本地优选工具和订阅转换器。解压后保留 `resources` 和 DLL 文件，日常使用只需启动 `forkedg.exe`。

**浏览器兼容版**供已有本地配置的用户使用。先退出桌面版，再用原 Windows 账户运行 `forkedg-browser.exe`，通过默认浏览器管理同一份配置。两个入口请勿同时运行。使用期间请保持面板标签页打开，需要立即结束服务时点击「桌面管理 → 停止兼容版」。

兼容入口需要 PowerShell 7 和带有效签名的 Node.js 24 或更高版本。安装位置要求和备用启动命令见[浏览器兼容说明](docs/windows-desktop.md#windows-桌面窗口打不开时)。

<a id="existing-site"></a>

## 接入已有站点

**桌面版已能正常使用时，直接登录并[复制订阅](#subscribe)即可。** 日常改节点、换手机或更新桌面程序都无需重建 Pages 项目。

首次在这台电脑使用时，打开「桌面管理 → 添加配置」，按手头的资料选择入口。

| 已有资料 | 操作 |
| --- | --- |
| 正在使用的域名和 UUID | 选「新建配置」，取消「为新站点生成 UUID」，填入原域名和原 UUID（v4） |
| 旧网页版的 Cloudflare KV | 选「从 KV 导入」，填入账户 ID、旧命名空间 ID 和只读令牌，设置本地管理密码 |
| `config.json` 或 KV 导出文件 | 选「从文件导入」，检查域名、UUID 和优选地址 |
| 桌面版 `.fkg` 加密备份 | 选「恢复备份」，用备份口令恢复成新配置，再用原管理密码登录 |

从 KV 导入只需要 `Workers KV Storage Read` 权限。程序读取 `config.json` 和可选的 `ADD.txt`，不改写旧 KV，也不保存令牌。如需通知或 Cloudflare 统计数据，请在导入后单独配置。详见[旧 KV 导入说明](docs/windows-desktop.md#可选从旧-kv-导入)。

从网页管理版迁移时，先保留旧站点和 KV，核对导入结果。旧网页版不提供桌面端的同步接口，启用域名订阅前请核对[配套部署要求](docs/windows-desktop.md#已有-pages-项目改用域名订阅)。桌面配套包不提供云端 `/admin`，仍需网页后台的用户请保留原部署，参阅[网页版指南](docs/web-deployment.md)。

<a id="new-pages"></a>

## 新建 Pages 站点

1. 在 Cloudflare 的「Workers 和 Pages」创建[直接上传项目](https://developers.cloudflare.com/pages/get-started/direct-upload/)，上传 `forkedg-forward-pages.zip`。记下分配的生产域名。也可以使用已关联到该项目的自定义域名。
2. 打开 `forkedg.exe`，选择「桌面管理 → 添加配置 → 新建配置」。填入配置名称、实际域名和本地管理密码。域名只填主机名，例如 `example.pages.dev`。保留「为新站点生成 UUID」，点击「创建并前往登录」。
3. 登录后回到「桌面管理」，点击「复制 UUID」。在 Pages 项目的「设置 → 变量和机密」选择生产环境，新增名为 `UUID` 的机密，粘贴刚才复制的值。本地管理密码无需上传。
4. 保存后用同一个 ZIP 创建新的生产部署，让设置生效。只用本机或局域网订阅时，云端配置到这里就完成了。若还需要[域名订阅](#cloud)，可以把下文的密钥和绑定一起配好再部署。

> 仓库根目录的 `_worker.js` 用于完整网页版。桌面版请使用配套的转发包。`forkedg-pages-adapter` 仅供[适配已有单文件 Worker](docs/windows-desktop.md#为已有单文件-worker-制作桌面配套包)，无法单独部署。

<a id="subscribe"></a>

## 保存节点并导入手机

1. 在「优选订阅生成」检查节点。想使用自己填写或测速选出的地址时，先把「优选订阅模式」设为「自定义订阅」，再核对「自定义优选」列表。修改后点击「保存节点」。
2. 打开「节点与订阅」。手机和电脑在同一网络时选「局域网」。需要跨网络更新时，先完成下方的[域名 HTTPS 设置](#cloud)。
3. 按客户端格式找到「Clash / Mihomo 订阅」「sing-box 订阅」或「Base64 订阅」，点击该行的「复制订阅」。在手机的「从 URL 添加」或「远程订阅」中粘贴完整链接并更新一次。
4. 确认客户端出现节点并能连接。以后链接不变时，直接刷新原订阅，无需重复添加。使用域名链接时，修改节点后还要在电脑上点一次「同步到云端」。

「导出文件」和「复制 YAML」等操作只保存当时的内容。需要持续更新，请使用订阅链接。更多格式见[本地转换说明](desktop/converter/README.md)。

### 同一局域网的多台设备

登录后，应用自动在一张可用网卡上提供只读订阅，无需另开共享开关。电脑可以接网线，手机可以连 Wi-Fi。**链接里是电脑的局域网地址**，请勿替换为手机 IP。切换配置、退出登录、会话到期或退出应用后，本机和局域网订阅都会暂停。

管理面板仅限本机访问。局域网订阅通过 HTTP 明文传输，请仅在可信网络登录。所有订阅链接都含下载令牌，请像保管密码一样保管链接和配置文件。

<a id="cloud"></a>

### 电脑关机后通过域名刷新

1. 在「节点与订阅 → 域名 HTTPS」查看订阅域名。项目自带的生产地址（如 `demo.pages.dev`）可直接使用。使用自己的域名时，请先[确认它已在该 Pages 项目生效](docs/windows-desktop.md#已有-pages-项目改用域名订阅)。展开「首次配置 Cloudflare Pages」，点击「复制 SUB_KEY」。
2. 在配套 Pages 项目的生产环境保留原 `UUID`，添加机密 `SUB_KEY`，粘贴刚复制的值。
3. 创建或选择一个 Workers KV 命名空间。在项目「设置 → 绑定」中添加 [KV 命名空间绑定](https://developers.cloudflare.com/pages/functions/bindings/)，变量名填 `SUB_KV`。保存后重新部署配套包。已有 Git 集成的项目请沿用对应的部署方式。
4. 回到桌面版，确认节点已保存，点「同步到云端」。首次成功后，复制「域名 HTTPS」下对应格式的链接导入手机。此前使用局域网链接的设备需更换一次订阅地址。

以后每次修改按 **保存节点 → 同步到云端 → 客户端刷新** 的顺序操作。看到「本机有更新待同步」时，域名链接仍然提供上一次同步的内容。

<a id="troubleshooting"></a>

## 常见问题

| 现象 | 先检查什么 |
| --- | --- |
| 局域网导入一直转圈 | 确认链接未使用 `127.0.0.1`。点「刷新网卡」，选择与手机 Wi-Fi 同网段的电脑网卡。电脑地址变了就重新复制链接 |
| 开 VPN 后无法刷新 | 在手机的 VPN 客户端中允许访问局域网。检查访客 Wi-Fi 和设备隔离。无法直连时可使用已同步的域名链接 |
| 同网设备仍然超时 | 检查 Windows 入站规则，仅允许可信子网访问 `forkedg.exe` 在对应网卡和本机地址上的 TCP `13337`，无需开放管理端口 |
| 用浏览器访问云端 `/admin` 返回 404 | 配套包只提供转发和可选的域名订阅。请从 Windows 客户端进入管理面板 |
| 域名同步返回 401、404 或 405 | 401 先核对域名、`UUID`、`SUB_KEY` 和电脑时间。404 或 405 先核对目标域名和已部署的包是否支持同步 |
| 域名同步返回 503 | 检查生产环境的 `UUID`、`SUB_KEY` 和 `SUB_KV` 绑定，确认修改后已重新部署 |
| 已经导入，但关机后无法连接 | 检查手机是否保留了上次下载的节点，再核对转发域名、UUID 和云端部署状态 |

## 备份与升级

在「桌面管理 → 创建加密备份」设置至少 8 个字符的独立备份口令，点击「保存备份」。每份 `.fkg` 对应一个配置，包含管理密码、密钥和日志。换电脑或 Windows 账户前逐个备份，口令与文件分开保管。

升级时先退出旧版，将新包完整解压到新目录。用原 Windows 账户登录，验证订阅刷新和实际连接，保留旧目录以便回退。详见[桌面版完整指南](docs/windows-desktop.md)。

反馈问题请附构建版本、使用的入口、订阅方式和错误文字。请遮盖密码、令牌、UUID、完整订阅地址和节点内容。

<a id="pages-github-setup"></a>
<a id="kv-api-token"></a>

## 其他部署方式

- [网页管理版](docs/web-deployment.md)保留了原来的 [Pages + GitHub 部署](docs/web-deployment.md#pages-github-setup)、[API 令牌设置](docs/web-deployment.md#kv-api-token)和[环境变量说明](docs/web-deployment.md#environment-variables)。
- [Windows CMD 部署工具](docs/pages-redeploy.md)用于网页版。其「再次部署」会删除并重建 Pages 项目，更新桌面版时无需运行。
- 自行部署普通 Worker 时，可使用独立转发入口 `forkedg-forward-worker`，详见 [Workers 部署步骤](docs/windows-desktop.md#从空白站点开始)。
- [分离部署](docs/split-deployment.md)适合将转发入口与私有管理服务分别部署和维护。

## 来源与许可

forkedg 基于 [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel) 修改。桌面应用、Worker 和网页源码采用 [GPL-2.0](LICENSE)。独立的 [local-cfdata 启动器](local-cfdata/README.md)采用 [GPL-3.0-or-later](local-cfdata/LICENSE)。第三方组件遵循各自的许可证。

[开发记录](DEVELOPMENT.md) · [上游更新记录](CHANGELOG) · [组件来源与致谢](ACKNOWLEDGEMENTS.md)
