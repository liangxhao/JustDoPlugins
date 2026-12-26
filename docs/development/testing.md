# 测试与验收

所有命令从仓库根目录执行。以下流程验证当前 `plugins/extensions/` 中的扩展；其余类型的测试要求随实际插件补充。先按[开发指南](README.md)准备依赖与 SDK，修改源码后重新构建。

MCP App 发布使用[接入 checklist](mcp-app-checklist.md)记录必需项和所选能力。认证来源、入口元数据和资源权限在匹配的 OpenClaw 环境中验收；没有选择的文件、连续编辑或恢复能力不作为发布门槛。

桌面伴随插件的发现、构建委托和完整包校验由 `npm test` 中的合成测试覆盖，具体范围见[独立构建](desktop-companion-builds.md)。当前尚无真实桌面伴随插件，MCP App 的浏览器检查不能替代该协议的实际运行验收。

## 自动验证

设置 `PLOTLY_GALLERY=1` 后运行 `node --test tests/plotly-ui.test.mjs`，可逐一检查图种选择器、绘制像素、当前实例内容和撤销。图集写入 `test-results/ui/plotly-gallery/`。另设 `PLOTLY_CASE=scattermap` 等图种名可单独排查并检查窄屏布局。

```sh
npm run check
npm run build
npm test
npm run test:ui
npm run pack:apps
```

| 命令                | 验证范围                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `npm run check`     | App 注册完整性及插件、共享实现、测试宿主的类型检查，使用匹配版本的公开 SDK                                         |
| `npm run build`     | 浏览器资源、stdio 服务、原生入口、完整性清单与第三方许可                                                           |
| `npm test`          | 注册 App 的浏览器规范检查，以及内容戳、准备确认、重复拒绝、端口、数据校验、CSV、XLSX、文件授权、MCP 服务和文档并发 |
| `npm run test:apps` | 单独检查自动发现的全部 App：真实握手、共享标题栏、窄宽度、独立回退及反例拒绝                                       |
| `npm run test:ui`   | 真实编辑器的保存、导出、重载、文件预览、源文件冲突、当前内容接口、一次撤销及真实聚合查询                           |
| `npm run pack:apps` | 先通过 App 规范检查，再制作独立导入目录与压缩包，计算交付包哈希                                                    |

测试和打包依赖已构建产物；App 检查会比较源码指纹和产物哈希，拒绝源码变化后未重新构建的结果。
`npm test`、`npm run test:apps` 和 `npm run pack:apps` 均需已安装 Chrome；测试不会自动下载浏览器，缺失时直接失败，不跳过规范检查。
单独排查时可运行 `node --test tests/xlsx-writeback.test.mjs`，或用 `npm run test:ui -- univer-write` 验证指定浏览器场景。

Plotly 的 stdio 和 Chrome 专项回归在 `npm test` 内运行，也可以用 `node --test tests/plotly*.test.mjs` 单独执行。浏览器验证覆盖不透明沙箱、曲面图像素、误差棒、导出、面板输入、当前实例读写、历史只读与授权文件副本。将 `PLOTLY_PACKAGE_DIR` 指向解压后的插件根目录，再运行 `node --test tests/plotly-ui.test.mjs`，可从交付包复制运行资源到新临时目录，使用空数据目录和新浏览器上下文复查离线启动。该测试限制浏览器请求并阻止 stdio 服务主动建立套接字连接。网络资源分支通过浏览器拦截合成 HTTPS 请求，验证瓦片、数据导入和脚本预览与执行，不请求真实公共服务。原生权限和审批仍需在匹配的 OpenClaw 环境中验证。

单独运行上述 Plotly 界面测试时，设置 `PLOTLY_GALLERY=1` 可遍历全部图表示例，结果写入 `test-results/ui/plotly-gallery/report.json`。另起一次测试并仅启用 `PLOTLY_BENCHMARK=1`，可记录十万点图表的打开、分页读取、快照、标题修改、缩放和反复关闭后的资源占用，结果写入 `test-results/ui/plotly/benchmark.json`。比较时保持 Chrome 版本和渲染后端一致，避免与其他浏览器测试并行。

浏览器模式还包括 `univer`、`perspective`、`univer-file`、`perspective-file`、`perspective-graph-file` 和 `perspective-json-file`。
`univer-history` 验证无需实时工具权限即可显示创建时的工作簿和导出，且键盘输入无法更改历史单元格。
`univer-history-saved` 和 `perspective-history-saved` 从工具实际保存的超预算结果开始，验证共用只读通道、
自动打开当前保存版，以及显示不同版本时的标记。`node --test tests/history-document.test.mjs` 验证插件端原生历史
核验、版本切换和分块读取，包括错会话、错工具、数据缺失与读取故障的区别，以及读取途中版本变化。

`node --test tests/live-editor-contract.test.mjs` 对 Univer 和 Perspective 复用同一套真实
AppBridge/Chrome 检查，普通未声明实时文档能力的其它 App 不被强制纳入该协议。
覆盖初始化文档库的 no-target、本地 `prepare_document`、未保存标题与当前表格内容、
撤销原生上下文和 MCP 工具权限后同一 iframe/编辑器及 snapshot/query 保留，
预检/保存明确失败、不改变文档且不重放，以及缺少原生 text context 时旧准备仍严格拒绝。
Perspective 场景还确认文档库未编译 WASM，打开分析后才启动引擎，并验证从工具栏为纯数值数据新建箱线图的实际聚合结果。
共享状态测试另覆盖协议未知版本/额外字段的默认行为、加载/关闭/快照冲突与排队摘要。
这些测试不启动真实 Gateway，不证明模型切换后的原生写入或静态资源已经接通；
需要补充的 L01–L08 原生验收见[实时文档生命周期](live-editor-lifecycle.md)。

`node tests/univer-offline.mjs` 验证增强后的 Univer：普通文档、减少动画、授权源文件三种场景。可单独传 `document`、`reduce` 或 `source`。覆盖真实中英文资源、agent 样式/工作表/行列/范围操作、一次撤销重做、原生键盘填充与共享公式、跨表引用、手改冲突、保存重开和四种下载格式；源文件场景核对值及格式写回、原件未知部件保留，以及结构/规则改动在写入前拒绝。报告和截图输出到 `test-results/ui/univer-offline/`，测试使用合成数据并拒绝公网请求。

`tests/univer-operations.test.mjs` 使用隔离的真实无界面引擎验证与界面共用的命令、公式引用和共享公式物化，另覆盖队列容量、取消、关闭、Worker 监听清理及真实 stdio 并发 revision。`tests/univer-features.test.mjs` 覆盖原生规则空态归一化、不可保留的 XLSX 功能明确拒绝及大表文本导出的边界扫描。

`tests/univer-offline-data-review.test.mjs` 验证行列元数据不能越过声明容量，以及只有隐藏/尺寸属性的空行空列在 XLSX 导入时的边界；`tests/xlsx.test.mjs` 同时检查这些空行导出、重新导入和原数据不变。

`node tests/app-usability.mjs` 验证两个 App 的人机协作流程，包含中文/普通动画与英文/减少动画的四个场景（可传 `univer-zh`、`univer-en`、`perspective-zh`、`perspective-en`）：空库首页、真实选择文件导入、Agent 创建/修改/保存、人手改后继续修改、过期保存拒绝、保存重开，以及延迟上下文确认时的串行发送和首页目标清理。使用真实键盘输入核对 Perspective 原生整数编辑，非法值必须在写入前拒绝。报告和截图位于 `test-results/ui/app-usability/`。

`tests/perspective-native-edit.test.mjs` 覆盖手工输入的完整数值与既有类型规则、捕获校验先于原生写入、监听幂等和销毁，以及完整分析 JSON 的紧凑序列化和往返。Chrome 文件场景还覆盖超过原有体积上限的分析和工作簿，检查导入、保存及重开。共享状态测试覆盖已确认保存后的读取失败和迟到的描述回包。

共享界面回归覆盖文档库分页和加载时保留搜索词、超过 100 份文档的继续读取，以及保留名称和带原后缀标题的安全导出文件名。CSV/TSV 源文件回归核对正常值写回，并在公式、格式或规则无法写回原格式时保留当前编辑，避免保存成功后丢失这些内容。

需要重现 Perspective 的完整非地图图集时，在最新构建后运行：

```sh
node tests/perspective-gallery.mjs
```

仅排查一个样例时可传 fixture ID，例如 `node tests/perspective-gallery.mjs density`。样例定义在 `tests/fixtures/perspective-gallery.mjs`，使用确定性的合成数据并覆盖已接入的展示器，以及阶梯线和山脊布局。测试执行真实 MCP 创建、界面保存、重开后的查询、导出前屏幕绘图区像素检查、原生导出及 App CSV 下载。报告和产物位于 `test-results/ui/perspective-gallery/`。

图集在不授予 `allow-same-origin` 的沙箱中加载真实分析结果，验证 App 能扩大初始 160px 容器并绘制表格或图表。图集检查实际绘图区，同时拒绝浏览器错误和公网请求。普通浏览器冒烟验证覆盖文档操作与文件入口。

`node tests/perspective-gallery.mjs y-bar --history` 使用真实 `analyze_data` 的自包含结果验证历史视图。测试宿主提供 `ui/view-read-only` 并拒绝实时 MCP 操作，检查绘图区、保存状态和调用计数。

`node tests/perspective-offline.mjs` 从真实 MCP 导入合成 NDJSON 与显式日期/整数类型，运行普通和减少动画两种浏览器设置，覆盖多面板 agent 创建、真实单元格点击联动、手动面板管理、旧内容戳冲突、保存重开及空面板恢复；普通模式还检查各类 App 下载并真实解码 Arrow/PNG。报告与截图输出到 `test-results/ui/perspective-offline/`。PNG 导出必须保留主视图的联动过滤，不能仅验证图片字节。

`tests/live-app.test.mjs` 验证内容戳、当前实例、同步失败、同步中手改、重复和未知操作、关闭以及摘要上限。`tests/live-app-checks.mjs` 通过真实 AppBridge 发现并调用 App 工具，验证未保存状态、输入提交、当前编辑器保留、Univer 稀疏修改与一次撤销，以及 Perspective 实际过滤聚合结果；同时核对文档库及业务调用计数没有被这些操作改变。`perspective-file` 覆盖 TSV 只读来源、分析配置及保存副本，`tests/loopback.test.mjs` 验证实际禁止端口释放、重新绑定和重试上限。
`tests/ui-state.test.mjs` 使用真实共享界面逻辑，覆盖保存期间已提交或尚未提交的输入、画布锁定、通知忙状态交接和导航等待。服务测试从复制到临时目录的独立产物运行，验证真实引擎拒绝无效表达式/筛选/聚合、失败后继续处理合法请求、校验后并发 revision 冲突，以及长文本分页的 UTF-8 上限和配置省略。
服务回归还覆盖取消创建/保存不落库、有效与无效图表样式、显式列类型及全空数值列。真实分析界面通过与 Datagrid 相同的公开表更新接口验证数据编辑标脏、源数据保存、全空列类型保持和重新打开，使用实际插件规范校验样式。

App 注册和发现统一位于 `scripts/apps.mjs`，仅扫描 `plugins/extensions/`。新增 `plugins/extensions/<name>/app.ts` 却没有注册 `mcpApp.contractVersion: 1`，或注册后缺少入口，检查直接失败；普通扩展不加入此列表。`tests/app-registration.test.mjs` 同时验证 skills、mcp-servers、hooks 不进入扩展 App 流程。测试从每个真实 MCP 服务列出并读取全部 App UI 资源，不维护另一份 App 名单。

`tests/app-contract-checks.mjs` 的同一组断言同时用于构建界面和四个故意不合规的 App，验证漏声明、只声明不处理、撤回不恢复及压缩画布都会被拒绝。通用检查证明实际能力声明、工具栏几何、按钮可访问、原 DOM 和未提交标题保留，以及布局通知不调用业务工具；编辑器内部撤销、选区、筛选和原生授权仍需专用测试与集成验收。

`node --test tests/sculta-ui.test.mjs` 用真实 Chrome 验证单视图和四视图的绘制、相机状态恢复、网格和线框切换、默认全宽到窄栏脚本收展、行号与当前行、语法高亮、双向滚动、草稿与选区保留、快捷键、导出和关闭。历史视图分别核对内嵌脚本、固定归档、旧引用提示和归档缺失，检查正常及减少动画设置下的加载状态、只读权限和 PNG 回退。`tests/sculta-viewer.test.mjs` 验证细长模型在宽、窄和俯视时的取景。`tests/sculta-server.test.mjs` 通过真实 stdio 服务核对导出格式、单位和版本冲突。两套测试覆盖超过原有大小限制的脚本与网格。`tests/history-document.test.mjs` 覆盖确切归档读取、创建事务回滚和历史授权。`tests/sculta-glb-validation.test.mjs` 覆盖静态网格的资源引用、访问器、图结构和大场景。

## 测试边界与宿主验收

服务测试使用真实 stdio MCP 子进程，覆盖声明、资源、持久化和跨进程冲突。
界面测试使用标准 AppBridge 和本机 Chrome，拒绝所有公网请求，检查真实编辑器、保存、导出和重新加载。
浏览器截图与验证记录输出到仓库 `test-results/ui/`；
它验证独立应用，不能代替产品内真实模型端到端验收。

宿主集成验收由宿主工程维护。发布时还需在匹配版本的宿主中验证目录和压缩包导入、
扩展启停、模型调用、文件资源读取、源文件保存与权限边界；独立 AppBridge 测试不能替代这项验收。
本仓库不要求宿主源码位于某个固定目录，宿主普通构建和测试也不依赖本仓库。

验收时核对以下操作是否符合插件的详细说明：

- 在干净环境中用完整目录或压缩包导入、启用、停用和卸载扩展。
- 发现 MCP 服务、打开手动入口、通过模型创建和重新打开文档。
- Univer 的文件预览、源文件保存、备份、外部修改冲突与授权失效。
- Perspective 的数据导入、分组筛选、视图保存与 CSV 导出。

### 接口与状态的验证方法

以下场景按插件实际声明的能力验收，不为完成清单而引入内容回执协议、版本数据库或模型编辑工具。界面放置、标签、焦点和窗口组织属于宿主工程的测试范围。

| 场景                          | 插件验证内容                                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 尺寸、主题与模式变化          | 通过标准 host context 通知，插件只更新必要样式与布局；保留未提交输入、选择和承诺的撤销／筛选状态，业务调用计数不增加                                                                              |
| 共享标题栏（本仓库 App 必需） | 双方支持 `ui/shared-header` v1 时，按有效尺寸仅调整顶部工具栏；独立布局、启用、重复通知、撤回、再次启用和无效值均覆盖，必要提示与按钮可访问，编辑器和业务调用计数保持不变；不支持的宿主仍完整回退 |
| 重复结果与等价通知            | 处理幂等，无重复初始化或更新循环；真实内容更新核对对象与代次，不覆盖并行编辑                                                                                                                      |
| 同名对象与来源隔离            | 不按标题或显示位置定位内容；跨服务／资源／原生会话的调用不能借用另一实例的权限                                                                                                                    |
| 可选的历史回执                | 使用实际 Gateway 投影后的响应，实时与历史中的目标、调用及确认状态一致；错角色／工具／调用／run、失败与未知状态不产生成功回执                                                                      |
| 自定义认证接口                | 旧 token、旧请求和迟到回包不能在会话、连接或权限变化后恢复操作；未知发送与写入不重放                                                                                                              |
| 持久化与恢复                  | 按已保存／已确认范围恢复；同内容并发读取不重复创建业务对象，不复活旧工具授权，也不假定一定有模型创建记录                                                                                          |

独立 `tests/host.ts` 验证标准 AppBridge 与插件界面，不模拟原生认证与历史投影。
需要相关能力时，在匹配版本的 OpenClaw 环境验证这些接口；不把独立页面通过报告为完整集成通过。
当前编辑状态的保留与重启后的持久内容恢复分别记录，截图相似不能证明未提交输入或撤销状态保留。

验证使用隔离状态目录、端口和合成数据，不读取真实用户历史或启动用户的 Gateway。
字段被原生历史过滤时，修复对应结果契约并用真实响应重验，不在 mock 中强行保留字段。
异常断言先在同一基础提交和环境中复现，区分本次回归与既有失败；报告列出通过、失败与未覆盖范围。
源码或测试改变后重新运行受影响验证，保留最终构建／包的身份。

## 报告与产物

`test-results/ui/` 保存浏览器截图、测试工作簿和验证记录，不纳入 Git。
安装目录位于 `dist/plugins/extensions/`，压缩包位于 `dist/archives/extensions/`。产物结构和验收要求见[构建与交付](delivery.md)。
