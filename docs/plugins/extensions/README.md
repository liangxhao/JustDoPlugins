# Extensions 原生扩展

本目录收录通过 OpenClaw 原生扩展机制安装的插件。当前扩展均附带 stdio MCP 服务及 MCP App，这些能力随扩展维护。下表描述当前实现的范围，宿主内集成仍需在匹配版本中按开发文档验收。

| 插件                                 | 扩展 ID           | MCP 服务      | 版本  | 用途                           |
| ------------------------------------ | ----------------- | ------------- | ----- | ------------------------------ |
| [Univer](univer/README.md)           | `univer-app`      | `univer`      | 0.1.0 | 离线表格、agent 样式与结构操作、文件预览及源文件写回 |
| [Perspective](perspective/README.md) | `perspective-app` | `perspective` | 0.1.0 | 14 种离线视图、多面板与点击联动；[覆盖边界](perspective/README.md#图表覆盖与上游边界) |
| [Knowledge Wiki](knowledge-wiki/README.md) | `knowledge-wiki-app` | `knowledge-wiki` | 0.3.0 | 文件归档与提取、知识审核、正文反链与断链检查、图谱工作台 |

## 能力对比

| 能力                           | Univer                      | Perspective                  |
| ------------------------------ | --------------------------- | ---------------------------- |
| 导入                           | XLSX、CSV、TSV、工作簿 JSON | CSV、TSV、JSON、NDJSON、Arrow |
| 导出                           | XLSX、CSV/TSV、完整工作簿 JSON | CSV、PNG、JSON、NDJSON、Arrow、静态 HTML、完整分析文档 |
| 编辑或分析                     | 样式、工作表/行列、公式、筛选排序、验证及条件格式 | 14 种视图、表达式、窗口、多面板及点击联动 |
| 工作区文件预览与源文件写回     | 预览、授权写回及保存副本    | 只读预览及保存文档副本       |
| 本地文档与版本冲突检查         | 支持                        | 支持                         |
| 发送前准备与当前内容读取       | 提交输入、等待同步、范围查询 | 等待同步、当前聚合结果查询   |
| 当前实例连续修改               | 按内容戳执行原生表格操作，保留撤销 | 按内容戳修改配置、工作区及源记录 |
| 当前实例保存                   | Agent 与界面共用本地保存/副本路径 | Agent 与界面共用本地保存/副本路径 |
| 手动入口首页                   | 新建、导入、格式说明和文档搜索 | 新建、导入、格式说明和文档搜索 |
| 图标与原生技能                 | 随扩展提供                  | 随扩展提供                   |
| 单行共享标题栏                 | 支持，协商失败恢复独立布局   | 支持，协商失败恢复独立布局    |
| 持久化文档上限                 | 8 MiB                       | 2 MiB                        |

具体容量、格式兼容性、MCP 工具和未支持能力见各插件详细文档，不能将上游产品的全部能力视为本扩展已经支持。
两层接口及补齐范围见[能力审查](../../development/app-capabilities.md)。

Knowledge Wiki 使用独立知识存储与工具，不属于上述工作簿接口：支持授权工作区下载导入、有限格式提取、固定整理批次、知识候选/CAS提交、本地字面检索与图谱。复杂格式、容量、证据与实际接入限制见其[唯一详细说明](knowledge-wiki/README.md)。

## 后续开发方向

新增 MCP App 优先复用可嵌入的前端组件；具体验证项、条件候选和暂缓专项见[后续计划与调研](../../plans/README.md)。需要原生集成或 App 的实现归入 extensions，独立服务归入 mcp-servers；候选完成实际开发和相应验收后再加入本列表。

## 源码与交付

| 插件        | 源码（相对仓库根目录） | 生成的独立导入目录（相对仓库根目录） |
| ----------- | ---------------------- | ------------------------------------ |
| Univer      | `plugins/extensions/univer/`      | `dist/plugins/extensions/univer/`               |
| Perspective | `plugins/extensions/perspective/` | `dist/plugins/extensions/perspective/`          |
| Knowledge Wiki | `plugins/extensions/knowledge-wiki/` | `dist/plugins/extensions/knowledge-wiki/` |

压缩包与 `SHA256SUMS` 位于 `dist/archives/extensions/`，版本来自插件包信息。
安装方式见[安装与使用](../../guides/install-and-use.md)，交付流程见[离线构建与交付](../../development/offline-delivery.md)。全部类型见[插件分类与列表](../README.md)。
