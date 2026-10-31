# 内容编辑器改造成 MCP App 的适配性

**状态：暂缓专项。** 本文保留历史适配性分析，其中的优先建议只适用于该专项；整体取舍统一见[计划总览](../README.md)，不表示已经启动开发。

核查日期：2026-10-23。本文在[候选选型](mcp-app-roadmap.md)基础上评估界面、同一编辑实例的操作接口及离线部署。结论来自上游文档、固定版本源码和本仓库实现，属于工程判断；尚未运行候选编辑器，也未通过实际宿主或最终包的断网验收。

## 结论与适合的形态

MCP App 可以提供完整的编辑工作区，也可以为外部编辑器提供交互预览和操作面板。这里的“完整编辑 App”指用户可以在 App 内完成首版约定的编辑与保存，不代表覆盖原产品的全部功能。官方 MCP、网页版本和标准 MCP App 是不同能力。

| 产品 | 推荐形态 | 改造适配性 | 主要新增工作与限制 |
| ---- | ---- | ---- | ---- |
| ONLYOFFICE Docs 10 | DOCX/PPTX 编辑 App | 高；优先评估实际使用价值 | 官方编辑器支持嵌入；需自研内容编辑 MCP、公开插件桥、内网编辑服务和保存回调。不是纯静态插件 |
| PhotoCraft 0.12 | 图片编辑 App | 中高；需修改 Web 接口 | 有 Web 编辑器，但桌面 MCP 不控制网页实例；需给当前网页会话增加查询、编辑、撤销和导出接口 |
| PdfCraft 0.11 | PDF 阅读、批注与页面整理 App | 中高；适合限定范围验证 | 有打开/保存消息桥；需适配沙箱、补编辑命令和持久保存回执。不承诺可靠的中文正文改写 |
| FilmCraft 0.10 | 短视频编辑 App | 接口条件较好，产品和性能风险高 | 网页有命令 API；仍需 App 协议、素材与导出适配。alpha 和单线程 Web 引擎限制首版范围 |
| Blender 官方 Lab MCP | 模型预览、场景与参数控制 App | 适合辅助操作形态 | 保留本地 Blender；App 显示模型或渲染结果并控制实际项目。不规划完整桌面界面移植 |
| DaVinci Resolve Studio | 素材、时间线摘要与渲染控制 App | 适合辅助操作形态 | 保留本地 Studio 与授权；App 提供预览和任务状态，按实际 MCP 工具范围开放操作 |
| Penpot（可选） | 矢量图与 UI 设计 App | 较高，但需完整内网服务 | 浏览器编辑器与官方 MCP 插件可复用；需解决确切文件/页面绑定、活动实例限制及嵌入验证 |

适配性与成熟度分别判断：网页接口齐全可以降低接入成本，却不能证明编辑器已经稳定；桌面产品成熟，也不能证明它的整个界面适合嵌入 Web 沙箱。

## 影响选型的源码与接口证据

### PhotoCraft：网页编辑器还缺当前实例的命令桥

[v0.12.0 Web 入口](https://github.com/storytold/photocraft/blob/v0.12.0/apps/photocraft-web/src/main.rs)明确说明浏览器版没有桌面的 TCP 控制服务。本次检查该入口与 [WebShell 实现](https://github.com/storytold/photocraft/blob/v0.12.0/apps/photocraft-web/src/web.rs)，未发现可直接复用、类似 FilmCraft 的完整网页命令桥。

因此，不能将网页编辑器与独立桌面 MCP 并列启动，就认为模型会修改用户正在看的画布。完整 App 路线需要修改 Web/WASM 入口，把有界命令送入实际画布使用的会话，返回执行结果与内容代次；保存改为取得字节并等待文件写入结果。若先复用桌面 bridge，则首版应明确为桌面编辑器的预览与控制 App。

### FilmCraft：现成网页 API 最接近所需的控制接口

[v0.10.0 Web 说明](https://github.com/storytold/filmcraft/blob/v0.10.0/docs/web.md)公开 `window.filmcraft`：可执行引擎命令、检查界面、截图、导入素材、打开工程及读取导出文件。[API 实现](https://github.com/storytold/filmcraft/blob/v0.10.0/apps/filmcraft-web/src/api.rs)与 [Web 入口](https://github.com/storytold/filmcraft/blob/v0.10.0/apps/filmcraft-web/src/lib.rs)把请求交给当前应用的控制队列，具备连接同一时间线的基础。

但该版本 Web 渲染、解码、混音与编码共用 UI 线程，部分依赖线程的桌面命令直接报错。因此建议只验证短素材的裁切、拼接、简单文字、音轨和一种导出组合；素材规模、播放流畅度与导出耗时应由实测决定。现成 API 不消除 alpha 成熟度和资源占用风险。

### PdfCraft：文件桥可参考，编辑和保存确认仍需补齐

[v0.11.0 Web 实现](https://github.com/storytold/pdfcraft/blob/v0.11.0/apps/pdfcraft-web/src/main.rs)提供 `pdfcraft:open/save/dirty/ready/failed` 消息，但接收分支只处理打开文件，尚不能据此从外部执行批注或页面修改。其桥要求同源父页面，不能直接照搬到当前带不透明来源沙箱的 App 包装中。

该桥的保存函数在发送消息成功时返回，尚无等待实际持久写入的确认协议。改造需补充保存完成和失败回执，再决定是否清除未保存状态。适合先做阅读、批注与页面整理；正文重排和中文文字编辑按上游实际支持范围另行评估。

### ONLYOFFICE：编辑器适合嵌入，后端和接口版本决定成本

[官方 Docs API 架构](https://api.onlyoffice.com/docs/docs-api/get-started/how-it-works)已覆盖浏览器编辑器、服务端编辑与转换、文档存储和保存流程，适合作为 Office App 基础。[公开插件接口](https://api.onlyoffice.com/docs/plugins/interacting-with-editors/overview)可操作当前文档、表格、演示文稿和 PDF；版本 10 的接口与旧版不同，必须锁定版本适配。

此路线需部署内网 Document Server，并提供文档读取、存储和回调；不是将一个 HTML 文件加入压缩包即可使用。内容操作可通过公开插件机制自研 MCP 桥；[Automation API](https://api.onlyoffice.com/docs/docs-api/usage-api/automation-api)的外部 Connector 是 Developer 版额外付费能力，不能当成社区版的默认接口。两条实现路线需按所选许可明确区分。

### Blender、DaVinci 与 Penpot：按实际运行实例接入

[Blender 官方 Lab](https://www.blender.org/lab/mcp-server/)与 [DaVinci 官方发布说明](https://www.blackmagicdesign.com/media/partial/release/20260908-03)提供的是本地产品接入依据，不是将整个原生 GUI 变成网页的方案。推荐 App 提供模型/渲染预览、参数、素材和任务状态，修改仍进入实际打开的项目。Blender 的 GLB 预览不是 `.blend` 的完整替代，不能用预览文件覆盖节点、修改器等原始工程状态。

[Penpot 官方 MCP 说明](https://help.penpot.app/mcp/)显示，其 MCP 插件控制当前聚焦页面，且同一时间只有一个活动 MCP 页签。它适合矢量与设计工作，但多 App 实例必须核对文件与页面归属；不能将“当前聚焦”当作某个固定视图的可靠身份。内网服务、字体与素材须完整部署，离线条件见候选选型。

## 本仓库需要补齐的共性部分

现有 App 协议与共享实现可以复用，但不能直接替代上游编辑器适配：

- **资源交付**：`shared/assets.ts` 当前只服务单个 `app.html`，连接默认关闭；Craft 发布包还含 WASM、JavaScript、字体以及视频音频组件。需按实际资源建立受限的本地服务与完整性校验，不能直接解压后放开任意地址访问。
- **沙箱运行**：现有包装保留祖先的不透明来源限制，内层 loopback 地址不自动恢复同源权限。验证 WebGL/WebGPU、Worker、音频、存储和文件导出；不以关闭沙箱、通配 CSP 或强行授予所有浏览器能力解决问题。
- **同一内容的操作**：手改、模型读取和模型修改必须指向同一编辑实例。使用宿主实际支持的公开能力与插件适配，管理内容代次、冲突和执行回执；标准 MCP 本身不保证任意工具可以控制已打开网页。不得通过重新打开文件覆盖未保存修改。
- **文件保存**：浏览器下载、生成导出字节和写回源文件是不同结果。按实际能力提供操作和完成状态，未确认写入时保留未保存标记。
- **App 规范**：接入标准 SDK，注册 `mcpApp.contractVersion: 1`，实现实际 `ui/shared-header` v1。上游 canvas 内的工具栏需要布局适配时修改实际界面，不能只加一个占位 DOM 通过检查。

这些是插件接入约束；宿主自身的窗口、菜单与界面位置由宿主工程负责，插件不依赖其私有实现。具体要求见[MCP App 开发与宿主接入](../../development/mcp-app-development.md)及[接入 checklist](../../development/mcp-app-checklist.md)。

## 建议先做的验证

若目标是尽快得到稳定、有使用价值的完整编辑工作流，优先验证 ONLYOFFICE 的 DOCX/PPTX，但前提是接受部署内网编辑服务。若优先考虑单机交付，则从 PhotoCraft 图片编辑或 PdfCraft 限定 PDF 功能开始，先验证 Web 命令桥与沙箱运行，不把桌面 MCP 可用当作完整 App 已可用。

FilmCraft 的接口适合做技术原型，待短素材播放和导出实测通过再扩大范围；Blender 与已有授权的 DaVinci 采用辅助操作 App，不以移植完整桌面界面作为首版目标。来源与离线条件见[调研路线](mcp-app-roadmap.md)，是否开展及验证顺序以[计划总览](../README.md)为准。

每个方向先完成一个可复现样例：用户手改，模型读取当前状态并继续修改，撤销，保存或导出，重开检查。再验证过期实例和迟到结果不会改错文档，并在真实沙箱、干净缓存、禁止公网的最终交付环境中复测。评估通过前不承诺完整格式兼容、大文件性能或最终离线可用。
