# Windows 本地订阅转换

桌面端使用独立的 Windows x64 [subconverter v0.9.9](https://github.com/asdlokj1qpi233/subconverter/releases/tag/v0.9.9) 命令行程序。每次导出启动一次 `--gen`，转换完成即退出。程序只读取安装目录中的组件，工作文件写入当前用户的临时目录。

## 支持范围

| 面板目标 | 桌面端处理方式 |
| --- | --- |
| `mixed` | 面板直接生成，无需转换器 |
| `clash`、`singbox` | 本地转换后沿用面板现有的格式修补 |
| `surge` | 默认版本 4，接受版本参数 2 到 5 |
| `quanx`、`loon` | 交由同一命令行程序转换 |

能否导入取决于目标客户端版本和转换器支持的节点类型。`emoji`、`list`、`scv`、`udp`、`tls13`、`append_type`、`sort` 只接受布尔值。`--gen` 固定展开规则，`expand=false` 不生效。该版本没有独立处理 `xudp` 的转换逻辑。不会执行面板传入的任意脚本、上传选项或外部转换地址。

## 订阅和规则的边界

面板通过一次性随机路径在 `127.0.0.1` 上短暂提供混合订阅。转换器本身不启动 HTTP 服务。命令行参数和标准输出均不包含订阅内容。转换失败会返回本地错误，不会把订阅发给 `SUBAPI`。应用关闭时取消进行中的任务，单次转换超时为 45 秒。

每项任务在独立的 `forkedg-convert-*` 临时目录生成配置和结果，结束时清理。结果可能包含明文节点信息。系统崩溃或强制终止应用可能留下临时文件，请勿将这些目录作为诊断资料分享。

`SUBCONFIG` 支持 `raw.githubusercontent.com` 上公开的 HTTPS INI 模板和规则文件。只接受无查询参数、无重定向的链接。模板可以包含 `[custom]`、`ruleset`、`custom_proxy_group` 以及值为 `true` 的 `enable_rule_generator` 和 `overwrite_original_rules`。分组支持 `select`、`url-test`、`fallback`、`load-balance`。请勿把私密信息写入公开规则地址。

模板最多 128 KiB，外部规则最多 32 个文件，每个最多 1 MiB，下载总时限为 12 秒。仅请求模板和规则本身。`list=true` 或未指定模板时跳过下载。默认模板不可用时使用本地 `Select` 分组和 `FINAL` 规则，原有分类分流在本次导出中不生效。自定义模板不可用时返回错误。

## 打包和测试

在 Windows GitHub Actions 运行器上，使用尚不存在的目标目录执行以下命令。

```powershell
pwsh ./desktop/converter/prepare.ps1 -Destination ./desktop/converter/bin
$env:SUBCONVERTER_DIR = (Resolve-Path ./desktop/converter/bin).Path
node --test tests/desktop-converter.test.cjs
```

准备脚本先核对 [Windows x64 压缩包的 SHA-256](https://github.com/asdlokj1qpi233/subconverter/releases/expanded_assets/v0.9.9)，再提取组件。打包时完整保留 `bin` 目录中的可执行文件、数据文件、上游 GPL v3 许可证、来源说明和[对应版本源码](https://github.com/asdlokj1qpi233/subconverter/tree/7fbb5215cc929075527162fd61b2c133db8b2f38)压缩包。运行时通过 `createLocalConverter({binaryDir})` 指向解压后的实际文件目录。

设置 `SUBCONVERTER_DIR` 后，测试会用合成订阅在本地回环地址运行真实的 Clash、sing-box 和 Surge 转换。未设置时只执行模拟测试。转换成功与各客户端的实际导入验收需要分别核实。
