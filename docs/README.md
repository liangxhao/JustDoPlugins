# 文档导航

本目录按通用使用、开发维护、后续计划和四类插件详情组织文档。根 README 只保留项目概览；插件的功能、工具和限制以各自的详细文档为准。

## 插件分类与使用

| 文档                                         | 内容                                           |
| -------------------------------------------- | ---------------------------------------------- |
| [插件分类与列表](plugins/README.md) | extensions、skills、mcp-servers、hooks 的分类与入口 |
| [Extensions 原生扩展](plugins/extensions/README.md) | 当前扩展、能力对比和交付目录 |
| [Skills 技能](plugins/skills/README.md) | 独立技能的目录约定，当前暂无实现 |
| [MCP Servers 独立服务](plugins/mcp-servers/README.md) | 独立 MCP 服务的目录约定，当前暂无实现 |
| [Hooks 事件钩子](plugins/hooks/README.md) | 独立钩子的目录约定，当前暂无实现 |
| [扩展安装与使用](guides/install-and-use.md) | 扩展的安装、启停、打开应用与本地文档 |
| [Univer](plugins/extensions/univer/README.md) | 表格编辑、文件预览、源文件保存、MCP 工具与限制 |
| [Perspective](plugins/extensions/perspective/README.md) | 数据导入、分析视图、MCP 工具与限制 |
| [Knowledge Wiki](plugins/extensions/knowledge-wiki/README.md) | 资料归档、可审核研究图谱、固定整理批次、知识版本与引用检索 |

## 开发与交付

总体设计：[个人领域知识库扩展方案](development/knowledge-wiki-design.md)；当前实现能力与限制以插件详细说明为准。

场景补充：[知识组织、查询与跨插件协作](development/knowledge-wiki-scenarios.md)，明确Wiki核心流程、证据包和下游职责。

对标记录：[Knowledge Wiki 业界对标与验收](development/knowledge-wiki-benchmark.md)，列出核验来源、实际差距、实现目标与验证边界。

| 文档                                                         | 内容                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------- |
| [开发指南](development/README.md)                            | 环境、SDK、目录职责、开发命令、分支和新增插件        |
| [MCP App 开发与宿主接入](development/mcp-app-development.md) | 必需与可选能力、身份来源、共享标题栏、稳定回执和恢复 |
| [MCP App 接入 checklist](development/mcp-app-checklist.md)   | 必需项、按需功能及真实宿主交付验收                   |
| [MCP App 能力审查与接口约定](development/app-capabilities.md) | Univer 与 Perspective 的补齐项、当前内容接口、连续修改及接入边界 |
| [实时文档准备与模型切换接入](development/live-editor-lifecycle.md) | 共用本地准备协议、当前原生依赖、宿主职责及模型切换回归用例 |
| [App 插件与 SDK 开发](development/app-plugin-development.md) | SDK 分工、清单与入口、Main/Browser 生命周期、信任与验证边界 |
| [桌面伴随插件的独立构建](development/desktop-companion-builds.md) | 独立协议的发现、工具准备、构建回执、打包与验证限制 |
| [架构与隔离边界](development/architecture.md)                | 扩展与 MCP App、存储、并发和离线资源                 |
| [测试与验收](development/testing.md)                         | 自动测试、历史投影、权限和插件状态保留验收     |
| [离线构建与交付](development/offline-delivery.md)            | 依赖准备、构建、打包、许可和完整性校验               |

## 后续计划与调研

计划与候选尚未成为已实现能力；实施状态和整体取舍统一维护在计划总览中，调研材料保留各自的核查日期与来源。

| 文档 | 内容 |
| ---- | ---- |
| [后续计划总览](plans/README.md) | 建议验证项、条件候选、暂缓专项，以及从验证到交付的步骤 |
| [轻量科研 MCP App 选型](plans/research/research-mcp-app-roadmap.md) | 脑图、文献关系图、精简科研图和运行依赖筛选 |
| [轻量科研组件扩展调研](plans/research/research-mcp-app-components.md) | 结构化实验方案、图片标注、科研图引擎及数学/科学 3D 候选 |
| [内容编辑选型与离线条件](plans/research/mcp-app-roadmap.md) | 暂缓专项：图像、PDF 编辑、Office、3D 和视频 |
| [内容编辑器 MCP App 适配性](plans/research/mcp-app-feasibility.md) | 暂缓专项：完整编辑、辅助操作形态、源码证据及改造边界 |

## 目录结构

- `guides/`：通用安装与使用说明。
- `development/`：开发、协议、测试及交付指南，入口见上表。
- `plans/`：未实现方向的状态总览；`research/` 保存带核查日期的调研证据。
- `plugins/<type>/<name>/`：插件详细说明；各类型的 `README.md` 维护插件列表。

新增插件时，在 `docs/plugins/<type>/<name>/` 下增加详细文档，并同步更新对应类型的插件列表和本页入口。源码目录 README 只提供导航；扩展交付包 README 从对应详细文档生成。以上路径以仓库根目录为基准。
