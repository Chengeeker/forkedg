# 独立部署转发 Worker 和管理订阅服务

新部署有两个独立的服务。原域名仍由转发入口接收请求。面板页面、管理 API 和订阅生成在同一个私有服务内，登录 Cookie 和订阅链接无需跨域。更新其中一个服务时，另一个服务可以继续使用原版本。

| 入口 | 运行职责 | 所需资源 |
| --- | --- | --- |
| [core/worker.mjs](../core/worker.mjs) | WebSocket、gRPC、XHTTP 转发，按原有优先级分流管理请求 | 现有 UUID、转发参数、名为 `PANEL` 的服务绑定 |
| [panel/worker.mjs](../panel/worker.mjs) | 登录、管理 API、配置、诊断、版本及公开页 | `ASSETS`、原管理凭据、原 KV 或原存储 API 配置 |
| [panel/subscriptions.mjs](../panel/subscriptions.mjs) | 订阅生成、转换和回源 | 随面板部署，复用同一份配置 |

两端分别打包 [shared](../shared) 中的公共函数。面板中的登录后连接检查需要网络工具。转发服务不导入面板代码，不读取 KV，也不需要订阅转换器。为兼容原客户端的自定义路径，普通 HTTP 请求通过 [Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/) 原样交给面板。有效传输直接在核心完成。绑定失效时，管理请求返回不缓存的 503。

## 选择交付包

在 [Split Workers 工作流](https://github.com/Chengeeker/forkedg/actions/workflows/split-workers.yml) 选择同一提交的成功运行。工作流运行回归测试，在 GitHub Actions 打包，再对交付文件重复测试。它没有部署权限，不创建 Release。

| 下载包 | 用途 |
| --- | --- |
| `forkedg-panel` | 私有面板 Worker，包括配置、订阅和五个静态资源 |
| `forkedg-core` | 以普通 Worker 运行的转发入口 |
| `forkedg-pages-core` | 继续使用原 Pages 项目时的转发入口，只有一个已打包的 `_worker.js` |

选择面板包和**一个**转发入口。解压至不同目录。普通 Worker 的包内已带 `wrangler.toml` 和打包好的 `worker.mjs`。按部署环境填好绑定后，可在各自解压目录使用 `wrangler deploy --no-bundle --config wrangler.toml` 上传。不要从仓库根目录运行此命令，根配置仍指向兼容版。

## 迁移顺序

1. 在原站点保存当前部署版本、域名、KV 命名空间 ID、环境设置和配置备份。记下管理页面显示的实际 UUID。保留现有站点及存储，先在隔离环境用测试凭据和测试 KV 验收。
2. 在同一 Cloudflare 账号部署 `forkedg-panel`，保持无公开路由、无 workers.dev 和预览地址。保留 [静态资源绑定](https://developers.cloudflare.com/workers/static-assets/binding/) 的 `run_worker_first = true` 和 `html_handling = "none"`，由面板检查会话后精确读取 HTML。若更改服务名，同步修改核心的 `PANEL` 目标。
3. 面板沿用原 `ADMIN`、`KEY`、`UUID`、`HOST`、`PATH`、通知及订阅配置。原来未显式设置 UUID 的面板可以继续按原管理凭据派生。原有 `HOST` 首项及公开域名参与链接或令牌生成。保留原值，避免替换为内部服务名。
4. 原来直接绑定 KV 的，在**解压目录**的面板配置中启用 `[[kv_namespaces]]`，绑定名填 `KV`，ID 使用原值。原来使用 API 的，只在面板上保留原 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN` 和 `KV_NAMESPACE_ID` 或 `KV_NAMESPACE_NAME`。迁移时优先明确指定已有 ID。不要把凭据、备份或填写后的配置提交到仓库。
5. 核心使用步骤 1 记录的 UUID，保留原转发变量。显式配置 UUID 后，核心无需管理员密码和存储令牌。若使用 `GO2SOCKS5`，两侧保持一致。若设置了公开首页 `URL`，两侧都保留它，供无效传输回退。未设置时沿用 404。
6. 普通 Worker 使用包内 `PANEL` 绑定。沿用 Pages 时，在原项目的 [服务绑定设置](https://developers.cloudflare.com/pages/functions/bindings/#service-bindings) 中添加同名绑定，目标选私有面板。先对预览环境验证，再切换生产部署。Pages 只上传 `forkedg-pages-core` 解压出的目录。Git 关联站点还需调整后续发布来源，避免下一次默认 `prepare-pages.cjs` 将单文件版重新发布。勿删除或重建原项目。

## 验收与回退

- 用原域名检查登录、旧 Cookie、配置读取和保存、连接检查、退出。未登录访问 `/admin` 或 `/admin/index.html` 都应跳转到登录页。
- 校验旧快捷入口、旧订阅令牌、客户端订阅、转换器回源，以及自定义 `HOST` 和 `PATH`。不要在工单或日志中粘贴真实链接。
- 用已有客户端分别验证 WebSocket、gRPC 和 XHTTP。仅在隔离环境模拟面板不可用，检查已有转发仍能工作。
- 面板改动只更新面板包，核心改动只更新核心包。改动共享逻辑时同时验证两端。回退可将对应服务切回先前部署。恢复单文件版时，先确认旧入口的原凭据和 KV 绑定仍有效，再恢复原部署与原构建设置。

仓库根目录的 [单文件版](../_worker.js)、旧 Pages 脚本及面板里的单文件复制功能为既有部署保留。单文件复制不会更新分离部署的两个服务。
