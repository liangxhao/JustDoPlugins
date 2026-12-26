# 安装与使用

Univer 用于编辑工作簿，Perspective 用于数据透视与联动图表，Sculta 用于脚本建模与三维预览，Plotly 用于科研与工程制图。各插件共用原生扩展安装流程。支持的文件格式和工具见[原生扩展列表](../plugins/extensions/README.md)。

## 安装准备

使用支持相应原生扩展、MCP 服务和 MCP Apps 能力的 OpenClaw 环境。公开 SDK 与运行接口需匹配各插件所选能力，当前验证版本及兼容约束见[开发指南](../development/README.md)和各插件详细说明。

导入时选择对应插件的完整交付目录或 `.tgz`。自行打包时，按[构建与交付](../development/delivery.md)生成并验证安装包。

## 导入与启用

1. 在宿主的扩展导入入口选择对应插件的独立目录或压缩包。
2. 导入完成后，按宿主支持的流程启用父扩展。
3. 确认扩展声明的 MCP 服务已发现，再从应用入口或模型创建工具打开。

可导入生成的 `dist/plugins/extensions/univer/`、`dist/plugins/extensions/perspective/`、`dist/plugins/extensions/sculta/`、`dist/plugins/extensions/plotly/` 或 `dist/archives/extensions/` 下对应的压缩包。以上路径均以仓库根目录为基准。

各扩展的 ID 与 MCP 服务名一致，分别为 `univer`、`perspective`、`sculta`、`plotly`。对应的 npm 包名为 `@local-mcp/univer`、`@local-mcp/perspective`、`@local-mcp/sculta`、`@local-mcp/plotly`，提供的 stdio 命令为 `local-mcp-univer`、`local-mcp-perspective`、`local-mcp-sculta`、`local-mcp-plotly`。宿主按各自清单启动随包服务。

插件随包包含静态资源与服务代码。运行使用宿主的 Node 24，不需要手工安装依赖、设置 API Key 或下载浏览器资源；附带的 MCP 服务由 OpenClaw 自动管理。
已经导入原生扩展时，不要重复手工配置同名 MCP 服务，以免覆盖原生服务。

## 打开与保存

1. 从首页导入文件或选择已有文档，也可以让模型创建并打开文档。Univer 可在编辑器中创建空白工作簿，Sculta 可从首页新建脚本模型，Plotly 可新建空白图或载入标定示例。
2. 编辑库里的文档时，点击“保存”更新当前版本。用“导出”将可下载文件写入你选择的位置。
3. 直接打开工作区文件时，Univer 的“保存”可将支持的改动写回获授权的源文件。Perspective 的“保存副本”将源数据和当前分析配置存入文档库。Univer 的文件预览也支持保存副本。

如果宿主支持发送前准备，可提交当前输入并同步编辑器内容。让模型继续当前编辑时，使用编辑器的读取和修改工具。查阅已保存版本时，从文档库定位。编辑完成后主动保存。

本地文档跨会话保留，不是当前对话的消息列表。旧版本保存会被拒绝；遇到冲突，先复制或导出未保存内容，再重新读取。当前不自动合并或后台自动保存。

## 停用、卸载与数据

各扩展声明需要持久插件目录，宿主通过插件数据 SDK 准备目录，并把同一绝对路径提供给 MCP 的 `PLUGIN_DATA` 和扩展的 `config.dataDirectory`。插件通过 SDK 实时配置读取自身目录。目录和配置可在线准备。缺少配置时明确拒绝运行。停用或卸载父扩展时，接入方须撤下它生成的 MCP 配置及应用入口，按数据保留策略处理用户文档。

备份文档库前先停用相关扩展并确认写入已结束，再复制整个 SDK 提供的数据目录，包括 SQLite WAL 和 Univer 的 `backups/`。原生源文件操作会核对 SDK 提供的目录与当前 MCP 服务的 `PLUGIN_DATA` 一致。

## 常见问题

| 现象                                | 检查方式                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| 找不到应用入口                      | 检查父扩展是否启用、MCP 是否发现、宿主是否支持相应入口及是否配置了同名覆盖服务 |
| 保存发生版本冲突                    | 保留或导出当前修改后重新读取，不反复提交旧 revision                            |
| 文件授权过期或权限改变              | 按插件提示重新取得文件授权，再读取或保存                                       |
| 格式或文件大小不支持                | 核对插件详细文档中的实际能力与容量上限                                         |
| 普通 MCP 客户端没有原生文件预览入口 | 该入口需要宿主的原生扩展适配，不能仅靠手动添加 stdio 服务获得                  |

## 开发时单独调试 MCP

构建后，从仓库根目录为单个服务指定独立的绝对数据目录。以下是 PowerShell 示例。

```powershell
$env:PLUGIN_DATA = Join-Path ([System.IO.Path]::GetTempPath()) ('univer-debug-' + [guid]::NewGuid())
node plugins/extensions/univer/dist/server.cjs

# 在另一个终端启动 Perspective
$env:PLUGIN_DATA = Join-Path ([System.IO.Path]::GetTempPath()) ('perspective-debug-' + [guid]::NewGuid())
node plugins/extensions/perspective/dist/server.cjs
```

手动配置 stdio 客户端时，将对应入口解析为本地实际路径后填入参数，并在进程环境中提供指向隔离目录的 `PLUGIN_DATA`。
独立 stdio 调试没有加载原生扩展的额外文件接口；完整接入与验证要求见[开发指南](../development/README.md)。
