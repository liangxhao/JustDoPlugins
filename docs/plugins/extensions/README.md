# Extensions 原生扩展

本目录收录通过 OpenClaw 原生扩展机制安装的插件。当前扩展均附带 stdio MCP 服务及 MCP App，这些能力随扩展维护。下表描述当前实现的范围，宿主内集成仍需在匹配版本中按开发文档验收。

| 插件                                 | 扩展 ID           | MCP 服务      | 版本  | 用途                           |
| ------------------------------------ | ----------------- | ------------- | ----- | ------------------------------ |
| [Univer](univer/README.md)           | `univer`      | `univer`      | [包信息](../../../plugins/extensions/univer/package.json) | 编辑工作簿、计算公式、预览并保存获授权的工作区文件 |
| [Perspective](perspective/README.md) | `perspective` | `perspective` | [包信息](../../../plugins/extensions/perspective/package.json) | 筛选、分组和透视数据，支持 15 种视图和多面板联动 |
| [Sculta](sculta/README.md)           | `sculta`      | `sculta`      | [包信息](../../../plugins/extensions/sculta/package.json) | 脚本建模、三维预览及 GLB、STL、STEP、3MF、PNG 导出 |
| [Plotly](plotly/README.md) | `plotly` | `plotly` | [包信息](../../../plugins/extensions/plotly/package.json) | 科研图表编辑、三维绘图及 SVG、PNG、JPEG、WebP 和 JSON 导出 |

## 能力对比

| 能力                           | Univer                      | Perspective                  |
| ------------------------------ | --------------------------- | ---------------------------- |
| 导入                           | XLSX、CSV、TSV、工作簿 JSON | CSV、TSV、JSON（含节点与边）、NDJSON、Arrow |
| 导出                           | XLSX、CSV/TSV、完整工作簿 JSON | CSV、PNG、JSON、NDJSON、Arrow、静态 HTML、完整分析文档 |
| 编辑或分析                     | 样式、工作表/行列、公式、筛选排序、验证及条件格式 | 14 种视图、表达式、窗口、多面板及点击联动 |
| 工作区文件预览与源文件写回     | 预览、授权写回及保存副本    | 只读预览及保存文档副本       |
| 本地文档与版本冲突检查         | 支持                        | 支持                         |
| 发送前准备与当前内容读取       | 提交输入、等待同步、范围查询 | 等待同步、当前聚合结果查询   |
| 当前实例连续修改               | 按内容戳执行原生表格操作，保留撤销 | 按内容戳修改配置、工作区及源记录 |
| 当前实例保存                   | Agent 与界面共用本地保存/副本路径 | Agent 与界面共用本地保存/副本路径 |
| 手动入口首页                   | 导入、格式说明和文档搜索 | 导入、格式说明和文档搜索 |
| 图标与原生技能                 | 随扩展提供                  | 随扩展提供                   |
| 单行共享标题栏                 | 支持，协商失败恢复独立布局   | 支持，协商失败恢复独立布局    |
| 持久化文档上限                 | 8 MiB                       | 2 MiB                        |

Sculta 支持从工作区打开 `.sculta`、`.glb` 和 `.stl`，提供单视图和正交四视图、可展开的语法高亮脚本编辑器、固定版本的历史预览、脚本保存副本、当前草稿修改和版本冲突检查。详细容量、格式、引擎限制与工具见各插件说明。
Plotly 支持从空白图、标定示例、Plotly JSON 或 CSV、TSV 开始，按路径分页查询和修改系列与布局。工作区文件可另存为文档副本。

两层接口及补齐范围见[能力审查](../../development/app-capabilities.md)。

## 后续开发方向

新增 MCP App 优先复用可嵌入的前端组件；具体验证项、条件候选和暂缓专项见[后续计划与调研](../../plans/README.md)。需要原生集成或 App 的实现归入 extensions，独立服务归入 mcp-servers；候选完成实际开发和相应验收后再加入本列表。

## 源码与交付

| 插件        | 源码（相对仓库根目录） | 生成的独立导入目录（相对仓库根目录） |
| ----------- | ---------------------- | ------------------------------------ |
| Univer      | `plugins/extensions/univer/`      | `dist/plugins/extensions/univer/`               |
| Perspective | `plugins/extensions/perspective/` | `dist/plugins/extensions/perspective/`          |
| Sculta      | `plugins/extensions/sculta/`      | `dist/plugins/extensions/sculta/`                |
| Plotly | `plugins/extensions/plotly/` | `dist/plugins/extensions/plotly/` |

压缩包与 `SHA256SUMS` 位于 `dist/archives/extensions/`，版本来自插件包信息。
安装方式见[安装与使用](../../guides/install-and-use.md)，交付流程见[构建与交付](../../development/delivery.md)。全部类型见[插件分类与列表](../README.md)。
