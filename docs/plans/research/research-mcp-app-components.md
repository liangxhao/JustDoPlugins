# 轻量科研 MCP App：扩展组件调研与比较

本文为组件调研快照，保留来源证据与适配限制。候选当前状态及整体实施顺序统一见[计划总览](../README.md)，备选引擎不自动对应新增插件。

核查日期：2026-10-30（Asia/Shanghai）；提交和发布日期使用 UTC。本文补充[轻量科研路线](research-mcp-app-roadmap.md)，研究可直接嵌入页面、无需另装科研软件、语言运行时、数据库服务或模型权重的组件。候选没有进入安装列表，本轮未新增依赖、构建候选或运行宿主。

本轮新增值得验证的业务方向是**结构化实验方案编辑**与**图片数据标注**。Vega-Lite 是现有科研出图方向的引擎备选；Fabric.js 是标注底座的备选；Mermaid 更适合作为已有文档中的渲染组件。它们不各自自动对应一个新插件。

## 上游证据与接入形态

Star 是本轮 GitHub 官方 API 查询约数，仅属于对应仓库。React Flow 的数字属于同时维护 React/Svelte 包的 xyflow 整仓。许可按实际 LICENSE 或包元数据核对，不能只依赖 GitHub 自动识别。维护证据区分具体包、默认分支、源码修复与文档更新；本表均为 2026 年。

| 组件 | Star 约数 | 近期证据（UTC） | 许可 | 组件已经提供什么 | 本仓仍需提供什么 |
| ---- | ---- | ---- | ---- | ---- | ---- |
| [React Flow / xyflow](https://github.com/xyflow/xyflow) | 38.8k，整仓 | [React 12.12.0，09-24](https://github.com/xyflow/xyflow/releases/tag/%40xyflow/react%4012.12.0)；[10-29 类型修复](https://github.com/xyflow/xyflow/commit/d4bc936edad07aba995dbdb8e2c63af8cdd631c9) | MIT | 可拖动节点、端口连线、选择、自定义节点与受控状态 | 科研节点 schema、参数表单、规则、撤销、保存及 MCP App |
| [Konva](https://github.com/konvajs/konva) | 14.9k | [10.9.0，10-15](https://github.com/konvajs/konva/releases/tag/10.9.0)；[10-23 事件修复](https://github.com/konvajs/konva/commit/57be2e3ab299cdb006e1723abe1703b855e26c22) | MIT，已核对实际文件 | Canvas 场景、事件、几何图形、拖动与变换控制 | 标注 UI、类别、原图坐标、撤销、格式导出及 MCP App |
| [Fabric.js](https://github.com/fabricjs/fabric.js) | 31.5k | [10-26 路径解析修复](https://github.com/fabricjs/fabric.js/commit/93f60bb02467ee9a5653e89fc7f8f314994874e0)；[稳定 7.4.0，05-18](https://github.com/fabricjs/fabric.js/releases/tag/v740) | MIT | 对象化 Canvas、选择、变换、序列化 | 同 Konva 的标注领域逻辑；作为另一底座，不同时安装 |
| [Vega-Lite](https://github.com/vega/vega-lite) | 5.5k | [v6.5.0，10-08](https://github.com/vega/vega-lite/releases/tag/v6.5.0) | BSD-3-Clause | JSON 图规格、统计图语法、组合视图与参数选择 | 受限规格编辑、资源控制、解释器、保存及 MCP App |
| [Mermaid](https://github.com/mermaid-js/mermaid) | 90.9k，整仓 | [10-28 标签布局修复](https://github.com/mermaid-js/mermaid/commit/1395ea06ec2f0329db1dcbc9bfb5690474dd9821) | MIT | 文本生成流程图、时序图等 | 源码编辑、状态与导出封装；优先作为文档组件 |
| [Apache ECharts](https://github.com/apache/echarts) | 67.6k | [6.1.0，05-19](https://github.com/apache/echarts/releases/tag/6.1.0)；10-04 主分支仅依赖维护 | Apache-2.0 | 可按需导入的图表、事件与 Canvas/SVG 渲染器 | 科研图模板、数据口径、编辑 UI 与规格保存 |

以上均按**本仓自行封装 MCP App**评估。官方组件、在线示例或产品名字不能证明上游已经提供本仓可安装的标准 MCP App。轻量指运行架构和可控范围；没有实测最终包、首开和内存前，不承诺某组件一定更小、更快。

## 新方向一：结构化实验方案编辑

建议基于 `@xyflow/react`。与自由绘图相比，它的新增价值必须是**图中的节点拥有可查询的研究参数和校验规则**，而不只是画框连线。

首版可固定四种节点：数据集、预处理、模型、评估。节点保存名称、研究说明、来源引用、输入输出类型和参数，边保存明确的数据流关系。用户拖动、连线或填写参数，模型通过受控数据修改同一图；插件检测缺失输入、类型不匹配与当前模板不允许的循环，保存结构化 JSON。

[自定义节点 API](https://reactflow.dev/learn/customization/custom-nodes)支持在节点里放表单；[连接校验](https://reactflow.dev/examples/interaction/validation)和[保存恢复](https://reactflow.dev/examples/interaction/save-and-restore)提供现成接口。撤销历史、领域校验与实例内容戳仍由本仓实现，不把 `toObject()` 当作完整的科研业务协议。

首版只编辑研究方案，不执行训练、不运行用户代码，不把示意的张量形状当作真实模型解析结果。它不是 ONNX 查看器、运行调度器或模型推理服务。自动布局、图片导出及复杂路由也不是本轮首版默认承诺；确需时单独核对依赖和许可。

React Flow 核心为 MIT，但[示例目录](https://reactflow.dev/examples)同时存在免费与 Pro 示例；不把付费示例代码当作核心包的一部分。选定版本时使用 React 包自身的 tag，不能把 monorepo 的 `releases/latest` 返回的 Svelte 版本写成 React 版本。第一版直接保存用户布局，避免为自动排版预先增加 ELK 等引擎。

**立项条件**：确有需要读取、比较或校验节点参数的研究任务。只需要普通流程图时，优先复用已有绘图或文档能力。

## 新方向二：轻量图片数据标注

### 高 Star 底座：Konva 优先，Fabric.js 备选

对视觉研究，首版可限定“用户授权图片 → 画矩形检测框 → 类别与备注 → 手动校正 → 导出标注”。多边形随后增加，不同时引入视频、自动分割、SAM、训练与协作平台。

Konva 是绘图底座，**不是开箱即用的数据标注器**。[10.9.0 包信息](https://github.com/konvajs/konva/blob/10.9.0/package.json)没有声明运行依赖，浏览器使用 Canvas，不需要 Node 的 canvas/skia 后端；[实际 LICENSE](https://github.com/konvajs/konva/blob/10.9.0/LICENSE)明确 MIT，即使 GitHub 的自动识别结果为 `NOASSERTION`。

必须补齐的业务规则包括原图尺寸与身份、区域坐标、类别、备注、版本、缩放和撤销。尤其[Transformer API](https://konvajs.org/api/Konva.Transformer.html)改变的是 `scaleX/scaleY`，不能把屏幕尺寸或未归一化的变换值直接当作原图标注。缩放、翻转、旋转和导出前须统一坐标约定，首版也可禁用不支持的变换。

保存领域 JSON，按[官方序列化建议](https://konvajs.org/docs/data_and_serialization/Best_Practices.html)由业务数据重建界面，不把整个舞台 JSON 作为唯一权威。COCO、YOLO 等格式的类别 ID、归一化、边界和几何支持不同，首版先选一种格式验证，不直接承诺全部互通。

图片只来自已授权字节或资源；不自动加载 URL，不将模型产生的任意 Canvas 配置或回调当作标注输入。检查图像解码尺寸、区域数量、Canvas 放大导出和内存；限制图层、清理对象与资源。[官方性能说明](https://konvajs.org/docs/performance/All_Performance_Tips.html)明确每层与高像素比都有额外 Canvas 成本，组件没有额外服务不等于处理大图免费。

Fabric.js 的对象化编辑同样可用，但其稳定 tag 为 `v740`、包版本 7.4.0，主线另有 [browser 分包](https://github.com/fabricjs/fabric.js/blob/93f60bb02467ee9a5653e89fc7f8f314994874e0/packages/browser/package.json)，根包仍保留 `fabric`。固定稳定版时核对其实际导入与 API，不混用主线 `@fabricjs/browser` 等新结构。当前方向不同时引入 Konva 与 Fabric.js。

### 更现成但社区较小：Annotorious

[Annotorious](https://github.com/annotorious/annotorious)约 869 Star，BSD-3-Clause；[10-20 的 v3.9.5 源码提交](https://github.com/annotorious/annotorious/commit/f780879410ff4f2d4fd0b2cb1ae1bd596a40fe65)提供近期维护证据。它有[图像标注 React 组件](https://annotorious.dev/react/image-annotation/)和[矩形/多边形、事件、读写及格式接口](https://annotorious.dev/api-reference/image-annotator/)，比从 Canvas 底座开始更接近真实任务。

它未达到本路线高 Star 主选参考，作为减少自研几何交互成本的条件备选，不能借旧仓或完整标注平台的 Star。GitHub 最新 Release 仍为 2025-05-27 的 v3.4.0，应区分已发布版本与近期源码。当前 [vanilla 实现](https://github.com/annotorious/annotorious/blob/main/packages/annotorious/src/Annotorious.ts)的 `setFilter` 仍仅警告未实现，不能仅凭 API 文档承诺筛选已可用。标签 UI、文件授权、领域保存和数据集格式仍需本仓提供。

## 科研出图：选一种引擎，不增加重复插件

| 引擎 | 更适合的场景 | 额外成本与边界 | 本轮判断 |
| ---- | ---- | ---- | ---- |
| [Plotly.js](research-mcp-app-roadmap.md#按需推进精简科研图) | 误差线、ROC/PR、消融图与较强的现成交互 | 按需 bundle；规格编辑、统计口径与本地资源由本仓负责 | 保留现有主候选 |
| [Vega-Lite](https://vega.github.io/vega-lite/) | 模型输出 JSON 图规格、分面与图层、可保存的声明式科研图 | 另有 Vega 运行时、表达式解释器和可选 embed；不能只计算编译器包体 | 值得与 Plotly 做同任务比较 |
| [ECharts](https://echarts.apache.org/handbook/en/basics/import/) | 通用交互图表与按需组件 | 须显式选 Canvas/SVG renderer；误差线与统计语义需按模板实现，禁止模型注入 JS 回调 | 引擎备选，无独立插件理由 |
| [Observable Plot](https://github.com/observablehq/plot) | 组合 SVG marks、简洁探索与回归图 | 约 5.4k Star，ISC；[最新稳定 v0.6.17](https://github.com/observablehq/plot/releases/tag/v0.6.17)为 2025-02-14，[05-16 的 src 提交](https://github.com/observablehq/plot/commit/356f579b1d947ee05a914420eddff0f29cee300a)只涉及类型，09-01 最新提交只改网页 canonical 链接 | 近期功能维护证据较弱，暂不优先替换现有候选 |

### Vega-Lite 的价值与必须验证的条件

它的主要优势是[JSON 图语法](https://vega.github.io/vega-lite/docs/spec.html)：模型只需提交受限数据规格，用户可在同一实例编辑字段、图层和参数，再保存为可复现的图文档。现成语法包括[误差线](https://vega.github.io/vega-lite/docs/errorbar.html)及[点选、框选参数](https://vega.github.io/vega-lite/docs/parameter.html)，不需要在 App 中执行模型生成的 JavaScript。

但 JSON 格式不等于没有执行与资源边界。Vega 默认会生成表达式函数，不能直接沿用本仓不允许 `unsafe-eval` 的页面配置。[官方解释器方案](https://vega.github.io/vega/usage/interpreter/)要求启用 AST 并提供 `vega-interpreter`。适配前先用真实 App CSP 验证，不修改宿主 CSP 绕过问题，也不假定解释器没有计算成本。

首版只允许内联已授权数据，拒绝 `data.url`、远程图像和外链资源，限制表达式、数据规模、分面数量与变换成本。为输入规格和配置分别设白名单；关闭时 `finalize()` 清理视图。若采用 [Vega-Embed](https://vega.github.io/vega-embed/)，关闭默认在线编辑器动作，并明确控制 loader、`ast`、`expr` 和允许的导出操作；用户规格中的 `usermeta.embedOptions` 也不得覆盖这些约束。

统计模板明确选择标准差、标准误或置信区间，不能静默接受图引擎默认口径。无论选哪个引擎，都只建设一个具有实际差异的科研图工作台；现有 Perspective 的常规筛选、透视和图表继续复用。

## 文档中的模型和算法示意：Mermaid

Mermaid 适合从文本生成算法流程、时序和模块关系图。[公开渲染 API](https://mermaid.js.org/config/usage)可在浏览器工作，但它不是自由拖动节点并自动反向修改源码的画布编辑器。文档已经具备 Mermaid 显示时优先复用，不为渲染同一语法单独维护一个 App。

运行时禁用自动扫描，只更新目标实例；使用固定安全配置、受限图种与资源，不加载 CDN，不执行文本里的点击回调或任意配置。布局规模、渲染错误与清理也需验证。宽泛开启 HTML 或点击行为会扩大资源和消息边界，不能因来源是模型就视为可信。

不要看到 `tiny` 名称就直接替换。[固定 12.2.0 来源的 Tiny README](https://github.com/mermaid-js/mermaid/blob/%40mermaid-js/tiny%4012.2.0/packages/tiny/README.md)明确缺少 Mindmap、Architecture、KaTeX 和懒加载，并以 CDN 使用为主；该子包不作为默认 npm 集成方案。对本仓需要的图种先核对所选版本，再离线打包实际资源。

## 公式与科学 3D：保留专业条件候选

这些库确实是浏览器组件，并非独立科研平台，但社区规模较小。不能为了覆盖领域把它们写成同时满足高 Star、近期维护和低成本的主选；明确需求后可以单独权衡。

| 组件 | Star 约数、许可 | 近期证据 | 值得保留的任务与限制 |
| ---- | ---- | ---- | ---- |
| [JSXGraph](https://github.com/jsxgraph/jsxgraph) | 1.5k；可选 MIT 或 LGPL-3.0-or-later | [v1.14.2，10-26](https://github.com/jsxgraph/jsxgraph/releases/tag/v1.14.2)；[10-28 3D 平面修复](https://github.com/jsxgraph/jsxgraph/commit/7e088d596f340b7bce4e6a89ed166fb5acfb24c1) | 滑块调激活/损失函数、切线、向量投影；先做受控函数模板，不执行任意 JS |
| [vtk.js](https://github.com/Kitware/vtk-js) | 1.5k；BSD-3-Clause | [v38.0.4，10-28](https://github.com/Kitware/vtk-js/releases/tag/v38.0.4) | 授权科学数据的三维显示、标量着色或切片；先限定一种格式，控制 GPU/包体，不等同完整 VTK 或仿真软件 |
| [function-plot](https://github.com/mauriciopoppe/function-plot) | 1.1k；MIT | [v1.26.0，10-11](https://github.com/mauriciopoppe/function-plot/releases/tag/v1.26.0) | 二维函数图；与科研图方向重叠，不单独立项 |
| [Mol*](https://github.com/molstar/molstar) | 1.0k；MIT | [v5.13.0，10-04](https://github.com/molstar/molstar/releases/tag/v5.13.0) | 只有分子/蛋白质研究需求时专项评估，默认数据源和资源须改成本地 |

JSXGraph 的 [COPYRIGHT](https://github.com/jsxgraph/jsxgraph/blob/main/COPYRIGHT)与[包元数据](https://github.com/jsxgraph/jsxgraph/blob/main/package.json)说明双选许可，GitHub 自动显示的 LGPL 不是唯一选择。[Text API](https://jsxgraph.org/docs/Text.html)的 MathJax 默认关闭；启用公式排版才另计本地资源。[vtk.js XMLReader](https://kitware.github.io/vtk-js/api/IO_XML_XMLReader.html)能接收 ArrayBuffer，可使用已授权字节而非开放任意路径或 URL；首版不额外引入 ITK/WASM、Draco 或远程渲染服务。

## 暂缓与排除记录

- [Math.js](https://github.com/josdejong/mathjs)约 15.1k Star、Apache-2.0，架构上可按需打包，但[最近 v15.2.0 发布提交](https://github.com/josdejong/mathjs/commit/fee4561840043a7473962367bbae6f15bbb3cebb)为 04-07；8 月最新提交只改 logo，不用它证明近期功能维护。若后续需要数值或单位运算，按[自定义打包](https://mathjs.org/docs/custom_bundling.html)与[表达式限制](https://mathjs.org/docs/expressions/security.html)另审，避免巨型矩阵和不受限函数；它没有现成 UI，也不是通用证明器。
- [MathBox](https://github.com/unconed/mathbox)约 1.5k Star，[最新提交](https://github.com/unconed/mathbox/commit/f80933e114ed8051c8182fe09b83837696b4f0e9)为 2023 年，不进入近期维护候选。
- [Recogito.js](https://github.com/recogito/recogito-js)及[独立 Label Studio Frontend](https://github.com/HumanSignal/label-studio-frontend)已归档；不能把完整主平台的 Star 或更新迁给这些组件。
- [react-image-annotate](https://github.com/UniversalDataTool/react-image-annotate)约 443 Star，最新主线提交为 2022 年；[imglab](https://github.com/NaturalIntelligence/imglab)约 1.0k Star，近期只核到拼写维护，均不进入主选。

## 对仓库的建议

保留原有脑图、关系图及科研图路线，本轮增加两种独立任务的候选说明，不同时创建所有插件。优先按实际需求选择：视觉数据研究先验证图片标注；需要参数化实验规划时验证 React Flow；科研出图只对 Plotly 与 Vega-Lite 做同任务比较。只有图表引擎差异，不构成增加多个同类插件的理由。

技术验证应记录固定组件版本、直接与传递资源、最终包大小、冷启动、内存和核心操作。结构化图验证节点参数、连线规则、撤销、重开与同实例修改；标注验证原图坐标、变换、导出与关闭；科研图验证统计口径、CSP、选区和离线导出。未知保存或修改不自动重放，切换与关闭后迟到结果不能进入新实例。

真正实现时仍按[MCP App 开发](../../development/mcp-app-development.md)、[接入 checklist](../../development/mcp-app-checklist.md)、[测试与验收](../../development/testing.md)及[离线交付](../../development/offline-delivery.md)执行。组件业务 API 不能代替原生会话和文件授权，不调用宿主私有接口，不读取真实用户数据作为测试。纯文档调研仅检查内容、相对链接与差异，不冒充运行验证通过。
