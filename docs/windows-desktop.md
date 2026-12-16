# forkedg Windows 桌面版

桌面应用负责管理、生成和导出配置。手机从文件或二维码导入节点后直接连接 Cloudflare，电脑无需持续运行。独立转发入口不提供登录、管理、日志查询、订阅或版本接口。

## 需要的文件

从同一次 [Windows desktop 构建](https://github.com/Chengeeker/forkedg/actions/workflows/windows-desktop.yml) 下载以下文件。解压到不同目录。

| 下载包 | 用途 |
| --- | --- |
| `forkedg-windows-x64` | Windows x64 桌面应用。完整解压，保留 resources 和 DLL，双击 forkedg.exe |
| `forkedg-forward-worker` | 普通 Worker 的独立转发入口，含 standalone.mjs、wrangler.toml 和许可证 |
| `forkedg-forward-pages` | 选择 Pages 时使用，目录中只包含 _worker.js |

云端只选一种入口。桌面应用不需要安装 Node、额外的本地数据库服务或 Vercel，也不需要管理员权限。当前为便携版，未使用 Windows 代码签名证书。构建不会发布站点或创建 Release。

## 从空白站点开始

1. 在 Cloudflare 中选择自己的 Worker 名称和域名。新建时可先保留平台默认示例页面，记录实际分配的 HTTPS 域名。已有用户请保留原 UUID 和域名，避免影响已导入的节点。
2. 在应用中打开「桌面管理 → 添加配置」，填写配置名称、实际域名和本地管理密码。新建站点保留「为新站点生成 UUID」。已经有 UUID 时取消勾选并输入原值。管理密码只用于解锁本机配置。
3. 登录后，在「桌面管理」复制 UUID。在对应 Cloudflare 项目中添加名为 `UUID` 的密钥，值为刚复制的 UUID。此版本要求显式设置 UUID v4。不要把它写进仓库、公开截图或聊天记录。
4. 普通 Worker 使用解压后的 `standalone.mjs`。如使用 Wrangler，先将解压目录中 `wrangler.toml` 的 name 改成已确认的项目名，在该目录用 `wrangler deploy --no-bundle --config wrangler.toml` 上传。Pages 则将专用包解压后的目录作为部署内容，设置密钥后重新部署。两者均无需绑定 PANEL、KV 或 ASSETS。仓库根目录的旧配置和重建脚本仍属于网页版。
5. 回到管理面板，使用「节点与订阅文件」查看单节点二维码，或在桌面管理中导出对应客户端的文件。保存的文件含连接凭据，只通过可信方式交给自己的手机。导出不会把订阅上传到公开服务器。
6. 手机导入**节点或文件**并保存到客户端。不要把桌面窗口的地址、临时地址或旧版 /sub 当作自动更新链接。关机之前先断开一次，关闭电脑并使用移动网络重新连接。确认能正常访问后再停用旧配置。

如果关机后不能连接，请先核对手机保存的是完整节点、域名是否指向实际部署、UUID 是否一致及云端是否可达。电脑关机不影响已导入节点新建连接。生成、修改、重新导出和本地通知需要打开桌面应用。更换域名、UUID 或线路参数后，请重新导入，不会自动同步到手机。

## 本地数据和迁移

- 应用使用 Windows 当前用户的 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 加密配置和 KV 内容，保存在应用用户数据目录的 `profiles.sqlite`。Windows 账户是本机保护边界。退出应用会清除登录会话，站点之间独立登录。更换电脑或 Windows 账户请用加密备份迁移。
- 在桌面管理中可以切换站点、修改名称或密码、导出 .fkg 加密备份。备份包括原管理密码、UUID、密钥和日志，请单独保管备份口令。恢复时用一个新配置名，随后用原管理密码登录。
- 「导入旧配置」接受包含 HOST 和 UUID 的 config.json，或包含 config.json 的 KV 原始字符串映射。单独导入 config.json 时没有独立保存的 ADD.txt、日志和完整的 API 凭据。脱敏的 Telegram 或 Cloudflare 凭据需重新填写。旧站点若设置了多个 HOST，请复查主机名列表。
- 桌面管理使用窗口内部的虚拟 HTTPS 来源。管理和登录接口不监听局域网端口。只有转换过程短时提供随机回环路径，Windows 优选工具由你点击后在 127.0.0.1:13336 启动。若端口已占用，应用不会接管它。
- 面板读取本地模板、二维码和地图组件。IP 数据、地图瓦片、外部规则、云端用量、通知和用户选择的外部数据源仍需要网络。诊断体现电脑所在网络。日志记录本地管理操作，关机期间的云端请求不会回写本机。
- [本地格式转换的支持范围](https://github.com/Chengeeker/forkedg/blob/main/desktop/converter/README.md) 包括 Clash、sing-box、Surge 等。原 SUBAPI 地址只保留供迁移，不将私有订阅交给线上转换器。仅处理支持的声明式规则。默认规则无法下载时会使用简化规则。转换器固定展开规则，不能单独切换 XUDP。请按具体客户端验证导入结果。

## 维护与回退

下载同一工作流的新版本，完整解压到新目录。保留上一个目录、配置备份及云端上一版本，先在新目录验收。回退时关闭新版后启动原目录的程序。云端和本机可分开回退，回退时仍需保持相同的 UUID 与域名。

桌面应用源代码按仓库 GPL-2.0 许可证提供。包内包含独立的 CFData-WEB 和 subconverter 组件及其许可、版本和对应源代码。
