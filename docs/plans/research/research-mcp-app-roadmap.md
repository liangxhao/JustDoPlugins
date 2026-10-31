# 轻量科研 MCP App 选型与开发路线

本文为调研快照，保留选型依据与首版边界。候选当前状态及整体实施顺序统一见[计划总览](../README.md)，本文不表示已经启动开发。

核查日期：2026-10-30（Asia/Shanghai）；维护证据的日期使用 UTC。本文只选择适合直接嵌入的前端组件：组件随扩展交付，浏览器完成主要交互，MCP 服务仅处理所需的工具、授权资源与保存。当前可安装插件仍为 [Univer](../../plugins/extensions/univer/README.md) 和 [Perspective](../../plugins/extensions/perspective/README.md)，本文候选尚未实现。

**优先验证 Markmap 论文结构脑图，再验证 Cytoscape.js 文献关系图；科研作图采用 Plotly.js 的精简模块按需推进。** Milkdown 研究笔记为条件候选。软件是否适合科研、能否自托管或是否带 MCP 服务，都不能代替可嵌入组件与轻量交付的判断。

进一步的[组件调研与比较](research-mcp-app-components.md)增加 React Flow 结构化实验方案、Konva 图片标注，以及 Vega-Lite 科研图引擎对比，记录数学/3D 专业组件及未入选原因。新增业务方向、同方向的引擎备选和文档渲染组件分别评估，不把每个库都变成独立插件。

## 轻量插件的准入条件

| 条件 | 本路线的要求 |
| ---- | ---- |
| 可嵌入 | 有公开的浏览器组件或 JS API，可以放进现有 App 页面；不移植整套独立产品 |
| 无额外运行环境 | 用户无需另装桌面软件、Python、Java、数据库服务、容器或模型权重；只使用现有宿主运行时与随包静态资源 |
| 功能范围小 | 一个明确任务即可闭环，例如编辑论文提纲并生成脑图；不建设文献平台、训练平台或完整 IDE |
| 可控制当前实例 | 模型通过受控数据或命令修改用户当前所见内容，用户能手改、撤销及导出；渲染库缺少的编辑 UI 明确由本仓实现 |
| 离线可交付 | JS、CSS、字体、Worker 和选配渲染资源全部随包，无 CDN、首次下载或公共服务回退 |
| 成本可核查 | 先按需构建，记录最终包大小、JS、字体及其他资源占比、冷启动与内存，再决定是否立项 |

这里的“轻量”先限定运行架构与任务范围。组件名称、npm 包大小或可运行于浏览器，并不能证明最终安装包小或内存占用低。本次没有构建候选，不给出未经测量的最终包体或性能承诺。

## 近期维护与社区证据

Star 为本轮 GitHub 官方 API 查询约数，只归属于所链接的仓库。主候选以 5k 以上作为社区规模参考，实际代码提交或稳定发布优先在 90 天内；不以推送时间、网页抓取时间代替维护事实。以下主候选都是前端库，**本仓库需自行封装为 MCP App**，未声明它们已有现成可安装插件。

| 前端组件 | Star 约数 | 近期维护证据（2026 年，UTC） | 许可 | 嵌入依据与拟议用途 |
| ---- | ---- | ---- | ---- | ---- |
| [Markmap](https://github.com/markmap/markmap) | 13.2k | [09-12 代码提交](https://github.com/markmap/markmap/commit/122bf0500ee7aca4f023c2465f7e26bf023eec52) | MIT | `markmap-lib` + `markmap-view`；Markdown 驱动论文提纲、方法分类与阅读脑图 |
| [Cytoscape.js](https://github.com/cytoscape/cytoscape.js) | 11.3k | [v3.34.4，10-15](https://github.com/cytoscape/cytoscape.js/releases/tag/v3.34.4) | MIT | 浏览器图数据、布局与事件 API；文献、方法、数据集和证据关系图 |
| [Plotly.js](https://github.com/plotly/plotly.js) | 18.4k | [v4.1.2，10-05](https://github.com/plotly/plotly.js/releases/tag/v4.1.2) | MIT | JS 绘图库，选精简 bundle；误差线、ROC/PR 和消融比较 |
| [Milkdown](https://github.com/Milkdown/milkdown) | 12.0k | [v7.23.0，10-27](https://github.com/Milkdown/milkdown/releases/tag/v7.23.0) | MIT | Markdown 编辑组件；按需研究笔记，避免再建文档平台 |

Markmap 有近期代码维护，但[GitHub 最新 release](https://github.com/markmap/markmap/releases/tag/v0.18.0)仍为 2024-12-19 的 v0.18.0，不能称近期发布。正式接入须核对所需修复是否进入选定 npm 版本；未发布功能应固定来源或等待发布，不能使用浮动分支。

## 第一优先：论文结构脑图

建议任务：把论文、方法综述或研究方案的 Markdown 提纲变成可折叠、缩放和定位的脑图。先接受用户或模型明确传入的提纲，不在插件内部抓论文、运行 OCR 或调用另一套模型服务。

[Markmap 官方用法](https://markmap.js.org/docs/packages--markmap-lib)提供 `Transformer.transform()`，将 Markdown 转为树；[浏览器视图](https://markmap.js.org/docs/packages--markmap-view)负责交互呈现。它是 Markdown 驱动的脑图渲染与浏览组件，不能直接当作已有完整节点编辑器。

首版只需要一个提纲编辑区和一个脑图区：修改 Markdown 后更新同一视图，保留折叠、缩放与定位；模型读取选中分支对应的原文，并按当前内容戳修改提纲；保存 Markdown 与必要视图状态。独立 SVG/HTML 导出由本仓封装并验证内嵌样式及字体，不假定浏览器 DOM 序列化就一定可离线重现。

使用 `markmap-lib/no-plugins` 与必要的插件白名单，核对 `getUsedAssets()` 的资源输出，不直接执行或加载用户数据中的 JS/CSS。公式和代码高亮若启用，所需资源本地化；首版可关闭这些选配功能。HTML、图片与链接按受控格式处理，外链不自动获取；脑图不承诺任意拖动后回写成等价 Markdown。

这一方向与表格、数据透视和自由绘图的分工明确，输入与保存格式简单，适合作为首个轻量验证。

## 第二优先：文献与证据关系图

使用 [Cytoscape.js 的公开 API](https://js.cytoscape.org/)，在当前页面接收有稳定节点 ID 的 JSON，展示文献、方法、数据集及它们之间的关系。首版只做节点/边表单、筛选、邻接关系、布局、选中子图摘要和 JSON/PNG 导出；不要求 Zotero、图数据库或在线学术 API。

节点与边的增删改表单、撤销历史、来源字段及 MCP 操作由本仓提供；图组件不自带完整文献管理业务。文献引用边应保留出处，“相关”“支持”“反驳”等语义边应区分人工标注与模型建议，不能把相似度冒充引用或证据。

首版选择内置布局，避免拉入不必要的布局扩展。图片、背景和外链不自动下载；限制节点数量和布局时间，关闭时停止布局并销毁实例。SVG 不是核心组件默认导出承诺，若确有需求，先评估对应扩展与额外资源。

相比通用绘图，这个 App 的价值应是可筛选、可查询且带来源的研究关系，而不是重复一个画框连线工具。

## 按需推进：精简科研图

Plotly.js 本身是可嵌入的 JS 库，适合保留，但不能原样引入所有图表模块。[官方 v4.1.2 bundle 说明](https://github.com/plotly/plotly.js/blob/v4.1.2/dist/README.md)列出：完整 minified bundle 约 4.83 MB，basic 约 1.2 MB，gzip 后约 401 kB。它们是上游分发文件指标，**不是本插件最终安装包大小**。

首版若只做消融柱状图、带误差线的散点/曲线和 ROC/PR，先验证 basic 的 `bar/scatter` 或自定义模块；不用地图、3D、WebGL、云服务与远程数据。置信带、统计预处理和编辑表单属于本仓首版设计，不把绘图库当作现成统计软件。

保存输入数据、figure-spec 与统计口径，导出 SVG/PNG。标准差、标准误与置信区间分别标明；坐标、单位、标签和论文尺寸可编辑。公式若需要 MathJax，另计本地字体与资源成本；首版可以先使用普通文本标签。[官方导出说明](https://plotly.com/javascript/static-image-export/)指出 WebGL 部分会在 SVG 中栅格化，后续扩大图种时应如实标注。

现有 Perspective 已有 14 种视图与多面板。只有误差范围、ROC/PR 或论文出图工作流构成实际缺口时，才建立独立 `scientific-figures` 扩展；普通折线图不值得重复开发。

## 条件候选：研究笔记编辑

[Milkdown](https://milkdown.dev/docs/guide/getting-started)可按需组装编辑核心、Markdown 语法与撤销；[Crepe](https://milkdown.dev/docs/guide/using-crepe)则提供较完整 UI。首版优先核对必要功能的实际构建成本，不默认装入完整编辑体验和所有渲染插件。

适合的任务是方法笔记、实验记录或阅读卡片，保存 Markdown，模型能在同一实例更新指定段落。公式、代码块、图片和图表均为选配：需要什么才加入相应本地资源。未准备的远程图片不自动加载，不接协作服务器或账号系统。

目标环境已有足够的 Markdown 编辑能力时，先复用已有能力，本方向不立项；不能仅因组件成熟就再做一个笔记应用。

## 可嵌入但不列为首批的候选

| 候选 | 证据 | 取舍 |
| ---- | ---- | ---- |
| [Excalidraw React 组件](https://docs.excalidraw.com/docs/@excalidraw/excalidraw/installation) | [主仓](https://github.com/excalidraw/excalidraw)约 134.8k Star，[10-27 功能提交](https://github.com/excalidraw/excalidraw/commit/14bb42edee3d6fee6be264e3ee78670b3b9cee79)；[安装说明源码](https://github.com/excalidraw/excalidraw/blob/master/dev-docs/docs/%40excalidraw/excalidraw/installation.mdx)要求自托管字体 | 组件适合内嵌，完整网站和协作系统不引入；目标环境已有图表编辑时，仅作为手绘白板替代选项，不重复建设。字体、导出资源与实际包体仍需测试 |
| [PDF.js](https://github.com/mozilla/pdf.js) | 约 54.1k Star，[10-03 发布](https://github.com/mozilla/pdf.js/releases/tag/v6.4.299)；[MCP 官方 PDF 示例](https://github.com/modelcontextprotocol/ext-apps/tree/07cda2513b0b691ac261ac69c856062c9afb2824/examples/pdf-server)是真正 MCP App | 可以保留为纯浏览器论文阅读器，但 PDF 引擎、Worker、字体/CMap 与解析内存使它不同于简单图组件。先衡量包体和阅读需求，不再作为无条件最轻方案；不捆绑 OCR/解析平台 |
| [MathLive](https://github.com/arnog/mathlive) | 约 2.2k Star，[公开 math-field API](https://cortexjs.io/mathfield/guides/integration/)可直接编辑公式 | 架构适合做选配公式组件，但未满足本轮高 Star 参考线，不靠其他公式库的 Star 补足，也不把公式输入等同于求解器 |

Excalidraw 主产品与 [excalidraw-mcp](https://github.com/excalidraw/excalidraw-mcp)是不同仓库。后者约 5.6k Star，但[默认分支最新提交](https://github.com/excalidraw/excalidraw-mcp/commit/157aa23ceb1976008aadc89eb05e3444060f09d6)为 2026-03-24，已超出本轮 180 天观察期；它不能借主产品维护时间通过近期活跃筛选。采用 React 组件也不等于已经接入该 MCP App。

## 移出轻量路线的方向

| 方向 | 移出原因 |
| ---- | ---- |
| Netron 模型查看 | 需要适配其应用级 Host 和内部页面，不具备本轮所需的成熟组件接入边界；不再优先移植完整应用 |
| marimo / JupyterLite 实验环境 | 需要 Python/WASM 运行时、包和代码执行治理，超出首期轻量任务 |
| Zotero 文献库连接 | 依赖用户另装应用或外部服务；轻量关系图先接受明确导入的数据 |
| Typst 完整研究写作 | 编译器、字体、模板和包管理扩大交付范围；本轮仅保留 Markdown 笔记组件评估 |
| Docling / GROBID / Marker | 语言运行时、解析服务或模型依赖明显，不能作为轻量阅读器的必装后端 |
| MLflow / FiftyOne | 属于独立实验或数据平台，部署与维护成本不符合本路线 |

这些工具可能有研究价值，但不进入本仓库当前轻量插件实施顺序。图像、Office、3D、视频的[内容编辑专项](mcp-app-roadmap.md)同样不自动纳入本路线；需要额外软件或服务时单独评估。

## 本仓库落地与验证

先完成一个 Markmap 技术验证，检查按需资源、Markdown 编辑与树更新、状态保留、导出、保存重开及关闭清理；记录包体、首开和内存证据，再决定是否交付正式插件。随后评估关系图，科研图和笔记各自满足新增价值后才立项，不同时建设四套应用。

有状态交互通过标准 MCP App 与现有共享能力完成。实现放入 `plugins/extensions/<name>/`，按[开发指南](../../development/README.md)注册 `mcpApp.contractVersion: 1`，实现共享标题栏；按需复用 `shared/live-app.ts` 的当前实例和内容戳保护，持久保存按 revision 检测冲突，不复制宿主聊天或执行状态。

前端库的业务数据 API 不提供原生会话或文件授权。文件只经公开协议资源或用户明确传入的数据进入；模型更新须落在同一实例，未知写入不重放。只把实际共用代码放进 `shared/`，不提前引入通用图编辑平台。

实现后按[MCP App 接入清单](../../development/mcp-app-checklist.md)、[测试与验收](../../development/testing.md)及[离线交付](../../development/offline-delivery.md)完成检查、构建、相关自动测试、真实浏览器验证及重新打包。最终包在隔离源码、空缓存、禁止公网的环境首开；接入方另验真实宿主的导入、启停、权限和文件行为。本次仅做调研与文档修订，未新增插件、依赖或运行验证。
