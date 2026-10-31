# 内容编辑插件选型与离线开发路线

**状态：暂缓专项。** 本文保留历史调研与本专项内部建议，不属于当前轻量插件实施顺序；整体取舍统一见[计划总览](../README.md)。

本文保留**图像、视频、3D 模型、PDF 和 Office 文档的查看与编辑**专项选型。新增插件当前取舍见[计划总览](../README.md)，先评估可嵌入前端组件；本页依赖独立软件或额外服务的候选不进入轻量主线。

若开展本专项，建议优先验证 **PhotoCraft 图片编辑**与 **ONLYOFFICE 的 DOCX/PPTX 编辑**，复用产品上游 MCP 与编辑器；缺少合适官方接口时明确区分公开 SDK 与本仓自研适配。PdfCraft、Blender 和 FilmCraft 分别覆盖 PDF、3D 和视频，按成熟度限定首版范围。当前可安装插件仍为 Univer、Perspective，见[扩展列表](../../plugins/extensions/README.md)；本页候选尚未成为新增实现。

关于能否做成完整编辑 App、网页命令桥缺口及本仓库的沙箱适配，见[内容编辑器 MCP App 适配性分析](mcp-app-feasibility.md)。产品价值优先级与技术改造成本分别判断，官方 MCP 可用不代表网页编辑实例已经可控。

## 筛选与证据口径

- 核查日期：2026-10-23。Star 使用各链接仓库自身的约数，发布和提交日期按 UTC；不将产品 Star 分配给独立第三方 MCP 仓库。
- 官方 MCP 指产品维护者提供的实现；官方 SDK 指上游公开接口，不等于上游已提供 MCP。MCP 客户端、文件管理服务和产品开发文档检索都不能代替编辑器 MCP。
- 普通 MCP 可操作桌面编辑器或返回预览，但不自动成为 MCP App。下表没有把这些产品声明为已经提供标准 MCP App；本仓库新增的 App 包装须单独实现和验收。
- 近期活动按 180 天内的发布或相关源码维护核对。Star 不能代替可用性；alpha、实验版、商业授权和服务依赖均单列。
- 离线要求覆盖编辑器、MCP 进程、字体、素材、编解码器、模型与帮助资源；运行时不从公网安装或更新。准备阶段可获取锁定依赖，运行阶段只能使用已交付资源或明确配置的内网服务。
- 本轮完成官方来源、版本、部分源码与发布文件核查，未启动这些产品或生成新增插件包，也未通过最终包断网验收。

## 核心候选

| 领域与建议 | 产品及 Star 约数 | 上游 MCP 状态 | 近期证据 | 适合首版的实际任务 |
| ---- | ---- | ---- | ---- | ---- |
| 图片：优先验证 | [PhotoCraft](https://github.com/storytold/photocraft)，71.0k | 同仓官方本地 MCP；支持无界面与桌面桥接模式 | [v0.12.0](https://github.com/storytold/photocraft/releases/tag/v0.12.0)，2026-10-21 | 裁剪、尺寸调整、图层、蒙版、文字、调色；保存编辑文件，导出 PNG/JPEG |
| Office：优先验证 | [ONLYOFFICE Docs](https://github.com/ONLYOFFICE/DocumentServer)，7.0k | 本路线使用官方编辑器与公开 API；编辑内容的 MCP 由本仓库适配 | [v10.0.0](https://github.com/ONLYOFFICE/DocumentServer/releases/tag/v10.0.0)，2026-10-12 | 编辑 DOCX 正文、段落和表格；编辑 PPTX 页面、文字与图片；保存与重开 |
| PDF：限定能力试点 | [PdfCraft](https://github.com/storytold/pdfcraft)，17.2k | 同仓官方本地 stdio MCP，上游明确为 alpha | [v0.11.0](https://github.com/storytold/pdfcraft/releases/tag/v0.11.0)，2026-10-21 | PDF 阅读、搜索、批注、页面拆分合并和重排、基础表单 |
| 3D：官方实验接入 | [Blender Lab MCP](https://www.blender.org/lab/mcp-server/)，其[官方服务仓](https://projects.blender.org/lab/blender_mcp)约 33 Star | Blender 官方 Lab 提供，实验性；需要 Blender 5.1+ 和配套 add-on | [v1.0.3](https://projects.blender.org/lab/blender_mcp/releases/tag/v1.0.3)，2026-09-11；仓库 9 月仍更新 | 读取和修改场景、对象、材质、节点；保存模型与输出预览 |
| 视频：限定能力试点 | [FilmCraft](https://github.com/storytold/filmcraft)，15.7k | 同仓官方 MCP、命令系统和 Web 版本，上游明确为 alpha | [v0.10.0](https://github.com/storytold/filmcraft/releases/tag/v0.10.0)，2026-10-21 | 短视频裁切拼接、文字与字幕、音轨调整、预览及 MP4 导出 |

Blender 满足常用产品、官方来源和近期维护要求，但其官方 MCP 本身不满足高 Star 条件，故列为实验候选，不冒充全部条件通过。PhotoCraft、PdfCraft、FilmCraft 来自同一上游团队，但各自的 Star、版本、能力与成熟度分别核查；不能凭一个产品表现推断其余产品已成熟。

## 图片：PhotoCraft

[官方控制协议](https://github.com/storytold/photocraft/blob/v0.12.0/docs/control-protocol.md#mcp-bridge)说明：

- `photocraft-cli mcp` 使用本地引擎，无需运行编辑器窗口。
- bridge 模式将工具调用转发给正在运行的桌面应用，可读取当前画布、执行操作、截图并保存。
- 桌面控制通道只接受 loopback 连接；文件操作使用配置的读取和写入根目录，未知编辑结果不自动重发。

已经读取 v0.12.0 Windows x64 portable ZIP 的目录，确认包含 `photocraft.exe` 与 `photocraft-cli.exe`，不是只有源码或安装说明。尚未执行这些二进制。[官方 Web 打包说明](https://github.com/storytold/photocraft/blob/v0.12.0/packaging/web/README.md)提供静态站点与自托管方式，release 也包含 Web ZIP。

首版应先验证一种完整工作流：打开真实图片或 PSD，用户与模型在同一文档上继续修改，撤销、保存，再重开检查。Web 编辑器与桌面 MCP 是不同运行实例；不能仅嵌入网页就声称 MCP 会修改该网页的当前画布。若先走桌面 bridge，App 先承担预览和状态展示；内嵌编辑需要另行打通同一实例的操作协议。

离线包需要预置 Web/WASM 或匹配平台的本地程序、字体与许可文件。Web 版本可按需加载字体，必须将字体清单和对应文件一起纳入本地资源。先验证常用格式与真实 PSD 样例，不承诺完整 Photoshop 往返或所有高级功能等价；Web 沙箱、图形后端和保存流程也要实际验证。

## Office：ONLYOFFICE 的编辑能力与 MCP 分开接入

[ONLYOFFICE Docs](https://github.com/ONLYOFFICE/DocumentServer)提供文档、电子表格、演示文稿和 PDF 编辑器，可部署在自己的服务器上。它能补足当前仓库缺少的 Word 文档和 PPT 编辑；现有 Univer 的能力继续按自身说明维护，不将其表格支持扩写为整个 Office 已覆盖。

[官方 DocSpace MCP](https://github.com/ONLYOFFICE/docspace-mcp)的主要职责是空间、文件、权限和文档工作流管理，不能据此宣称已经有外部 MCP 可以修改当前文档内容。[Desktop Editors 连接 MCP](https://api.onlyoffice.com/docs/desktop-editors/usage-api/connecting-mcp-servers)说明的是编辑器作为客户端连接工具，也不能直接作为本仓库的编辑 MCP 服务。

拟采用官方 Docs API 嵌入编辑器，并用[公开插件接口](https://api.onlyoffice.com/docs/plugins/interacting-with-editors/overview)实现受控的内容操作。MCP 适配由本仓库维护，文档与包元数据中明确标注。版本 10.0 的插件接口与早期版本存在区别，按固定版本编写适配；不能使用私有编辑器模块。

[Automation API](https://api.onlyoffice.com/docs/docs-api/usage-api/automation-api)是 Developer 版的额外商业能力，不把它当作社区版默认可用接口。选定版本、许可与插件接口后，先验证 DOCX 段落/表格和 PPTX 页面/文本/图片编辑，再决定是否增加更复杂自动化。

离线环境同时需要内网 Document Server、文档读取与保存回调服务、字体、模板和转换依赖。插件不能只交付一个打开公网编辑器的链接；服务地址通过配置提供。验收覆盖真实 DOCX/PPTX 的显示、手改、模型修改、撤销、保存回调、原文件冲突和重开，保留图片、表格及版式的实际兼容范围。

## PDF：PdfCraft

[官方 README](https://github.com/storytold/pdfcraft)提供 `pdfcraft-cli mcp --root ...`：本地 stdio、按需启动，不主动开放网络端口。页面、批注、表单和文件操作来自其本地引擎，桌面版与 Web 版均有发布产物。

上游明确标为 alpha，并说明已有正文编辑、特别是中文和复杂文字方向、OCR、Office 往返等能力仍有限。因此首版只承诺阅读、搜索、批注、页面整理与经验证的基础表单。**不能将它推荐为可靠的中文 PDF 正文编辑器或 Office 转换器。**

验收重点是中文显示与字体、批注位置、表单字段值与显示一致、保存重开以及页面重排后的内容完整性。扫描件 OCR 仅在模型、字库与语言覆盖已经核实并预置时增加；不依赖首次下载。加密和签名文件按实际支持范围处理，不把普通编辑成功等同于原签名仍有效。

## 视频：FilmCraft 与已有 DaVinci Resolve Studio 环境

[FilmCraft 官方控制说明](https://github.com/storytold/filmcraft/blob/v0.10.0/docs/control-protocol.md)和 [Web 说明](https://github.com/storytold/filmcraft/blob/v0.10.0/docs/web.md)提供命令、MCP 和浏览器运行方式。它适合验证能否把视频素材、时间线、预览和导出组合成离线插件。

上游仍为 alpha，不能以命令数量或 Star 推断可以替代成熟剪辑软件。首版使用短小的本地素材，限定裁切、顺序拼接、简单字幕与音轨和一种已验证的导出组合。分别记录原生版与 Web 版的编解码、性能及文件访问差异；不能将原生版格式支持直接复制为浏览器承诺。

有 DaVinci Resolve Studio 环境时，优先评估其自带能力：[21.1 官方发布说明](https://www.blackmagicdesign.com/media/partial/release/20260908-03)确认 AI 接入；已读取[官方 21.1 手册](https://documents.blackmagicdesign.com/UserManuals/DaVinci_Resolve_21.1_Reference_Manual.pdf#page=4318)第 4318 页，确认内置 MCP、Studio 版及项目/时间线操作。官方支持目录还列出 2026-10-02 的 Studio 21.1.1 更新。

此路线依赖已安装的 Studio 与适合内网的有效授权，没有可比较的独立 GitHub Star。工具目录、插件和编码依赖、许可断网行为仍须在目标安装版验证，不能把云授权或云素材工作流算作离线通过。原生编辑器窗口与 MCP App 预览分开设计，不承诺在 Web iframe 中完整运行 Resolve。

## 3D：Blender 官方 Lab

[Blender 官方页面](https://www.blender.org/lab/mcp-server/)明确将官方 Lab add-on、MCP server 与客户端作为独立组件，并要求 Blender 5.1 或以上。它是官方实验项目，不是高 Star 社区桥接的改名。

首版基于本地 `.blend` 项目，验证对象、材质、场景和节点修改，以及保存与预览。3D 查看 App 可采用本地导出的 glTF/GLB 或渲染结果；静态预览不等于已经把完整 Blender 编辑器嵌入宿主。编辑操作必须指向当前实际打开的项目，预览刷新不能重新执行建模操作。

离线交付覆盖 Blender、对应 add-on、MCP Bundle 和本地素材。禁用依赖云端的资产搜索与生成工作流，不将第三方素材下载能力纳入首版。官方执行能力可运行 Blender Python，目标范围、工作区与进程网络行为仍须按实际工具审查。

## 可选的矢量设计与暂缓项

[Penpot](https://github.com/penpot/penpot)，约 61.5k Star，适合矢量图、UI 设计稿和原型，不能替代照片编辑器。官方 MCP 已[迁入主仓](https://github.com/penpot/penpot/tree/develop/mcp)，旧独立仓已归档；主仓 MCP 目录 2026-10-17 仍有维护。npm 稳定 MCP 包为 [2.15.4](https://registry.npmjs.org/@penpot%2Fmcp/2.15.4)，发布于 2026-06-02，接入时与实际 Penpot 版本配对。

按[官方自托管指南](https://help.penpot.app/technical-guide/getting-started/)部署完整内网 Penpot，再连接本地/内网 MCP 与插件服务。仅本地运行 MCP、编辑器仍打开 SaaS 的方式不符合离线要求。[官方 Docker 配置](https://github.com/penpot/penpot/blob/develop/docker/images/docker-compose.yaml)默认启用匿名遥测，须设置 `PENPOT_TELEMETRY_ENABLED=false`，并核查字体、素材、邮件和外部认证依赖。

以下不列作当前成熟离线主选：

- [OpenCut](https://github.com/OpenCut-app/OpenCut)主仓仍把 MCP 列为重写目标，不能把路线图当作已发布编辑接口。
- [Adobe for creativity](https://developer.adobe.com/adobe-for-creativity/)与 [Run-Workflow](https://helpx.adobe.com/firefly/web/work-with-enterprise-features/creative-production/run-workflow-mcp-overview.html)是官方服务，但不能作为无需公网的本地 Photoshop/Premiere 编辑接入。
- [Illustrator Beta](https://helpx.adobe.com/illustrator/desktop/connect-with-other-apps-and-tools/about-using-ai-tools-with-illustrator.html)已有本地官方 MCP，仍须单独核验 Beta 版本与长期断网授权条件；不直接列为完全隔离内网可用。
- 各种 Word、PowerPoint、GIMP、Krita 等第三方桥接不能因产品名熟悉就标作产品官方；按确切仓库和功能重新核查。

## 实施与验收入口

本页仅保留选型证据与候选的离线条件。是否开展、验证顺序及从候选到交付的步骤统一见[计划总览](../README.md#从候选到可交付插件)；完整编辑与辅助操作形态的具体取舍见[适配性分析](mcp-app-feasibility.md)。

工程约束与验收分别以[MCP App 开发与接入](../../development/mcp-app-development.md)、[接入 checklist](../../development/mcp-app-checklist.md)、[测试与验收](../../development/testing.md)和[离线交付](../../development/offline-delivery.md)为准，不在调研快照中重复维护。
