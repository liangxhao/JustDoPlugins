# Plotly 科研与工程制图

以 OpenClaw 原生扩展形式导入完整目录或压缩包并启用。扩展 ID 与随包 stdio MCP 服务均为 `plotly`，包含 `plotly-charting` Skill。运行需要 Node 24.16.0 或更高的 24.x 版本，以及支持 MCP Apps 的宿主。工具通过宿主授权，图表在本机浏览器环境绘制。无需额外安装 Python、绘图服务或外部字体。

## 从数据到图表

1. 打开插件首页。选择“误差棒与置信带示例”查看载荷传感器标定，或新建空白图并在“数据系列”选择示例类型。添加的示例使用合成数据，请替换为实际测量值。
2. 也可导入 UTF-8 的 `.plotly`、`.json`、`.csv` 或 `.tsv`。前两种文件使用原生 Figure JSON。表格需要 2–100 个唯一且非空的列名，至少一行数据，数据区最多 200 万个单元格。第一列为 X，其余列各绘制一条曲线，空单元格为 null。工作区打开需要文件授权，原文件只读，修改后可保存文档副本。
3. 在“数据系列”中选择系列，编辑名称、数据数组、线条、标记、填充与误差棒。在“排版”中调整坐标轴、单位、刻度、字号、图例、边距和像素尺寸。三维图可设置投影及视点。选择“应用”更新画布，选择“取消”放弃面板中尚未应用的输入。图中可缩放、平移、拖动图例、切换系列可见性，在适用的图种上还可绘制形状或旋转视角。
4. 用 JSON 面板编辑完整的 `data`、`layout`、可选的 `frames` 与交互配置 `config`。可设置子图、双轴、注释、模板、滑块和更新菜单。保存、导出或宿主准备当前内容时会先尝试提交面板输入。无效输入会中断操作并保留面板草稿。已应用修改可撤销、重做，历史栈最多 30 步，每个栈按序列化长度估算限制为 32 MiB，超大图可能没有可撤销的步骤。
5. 保存到本地文档库，或另存副本。导出 JSON 可继续编辑。导出 SVG 适用于论文排版，WebGL 图层（如三维曲面）和图片可能嵌入栅格内容。另可导出 PNG、JPEG、WebP。可指定画布宽高固定输出尺寸，未指定时按预览区域确定。界面跟随宿主主题，图纸默认保持白底，可用布局颜色单独设置。

### 网络资源和在线底图

在可编辑图表中打开“网络”。选择类型并输入 HTTPS 地址。Figure JSON、CSV、TSV、GeoJSON 导入后替换当前图表，可撤销。GeoJSON 按要素序号创建区域图，请替换为实际数值。PNG、JPEG、WebP 加为背景。单次导入上限 8 MiB，超时 20 秒。图表通过可选 AppBridge 能力 `ui/browser-get` v1 使用宿主的浏览器专属代理设置，适用于数据、图片、脚本下载和地图瓦片。首次访问新站点时宿主可能要求确认。连接失败不会改走通用代理重试。未提供该能力的旧宿主沿用窗口网络设置，“网络”对话框会标明当前路径。服务端需允许来自不透明源的跨域读取。导入不携带凭据，不跟随重定向。使用可信服务，网址格式检查无法确定域名最终解析到哪个网络。

在“排版”中选择底图并应用，或提供原生 `layout.map.layers`。再打开“网络”核对模板并点击“连接以上瓦片”。本次视图内平移、缩放与导出可能向服务商发送瓦片坐标。可以随时断开。重新打开文档需重新连接。可选 `open-street-map`、`carto-positron`、`carto-darkmatter`、`carto-voyager` 对应的栅格底图。使用第三方服务前请核实其使用与署名要求。例如 [OpenStreetMap 公共瓦片](https://operations.osmfoundation.org/policies/tiles/) 要求原生客户端提供可识别的应用身份。使用通用浏览器标识的环境请改用获准接入的瓦片服务。自定义来源请使用受信任的 HTTPS XYZ 模板，不含查询串和凭据。模板将随文档保存，瓦片通过 MapLibre 加载，和网络导入使用相同的代理设置。瓦片仅接受静态 PNG、JPEG、WebP，每张最多 8 MiB、1024² 像素。下例的示意域名需换成实际服务。

```json
{"map":{"layers":[{"type":"raster","sourcetype":"raster","below":"traces","source":["https://tiles.example.org/{z}/{x}/{y}.png"]}]}}
```

### 运行 JavaScript

点击“JS”输入代码或打开脚本文件。也可在“网络”中选择 JavaScript 下载并检查源码，点击“运行并应用”才会执行。同步脚本可以访问当前图表的 `figure` 副本，返回图表或调用 `Plotly.newPlot`、`Plotly.react` 提交绘图参数。示例为 `return {data: [{x:[1,2,3], y:[2,4,8]}]};`。运行结果可撤销。保存的是图表数据，脚本不会随文档重放。

脚本在独立 QuickJS 环境内执行，不能访问 DOM、网络、文件、宿主或模块加载器。源码最多 64 KiB，输入及输出各 4 MiB，堆上限 64 MiB，执行时间约 1.5 秒。需要外部数据时先通过“网络”导入。

### 矢量输出

“SVG · 原生”保留 Plotly 导出结果。“纯矢量 SVG”优先把普通坐标数组的 WebGL 散点、极坐标和三元图转换为对应 SVG 系列，最多合计 12000 点。系列模板可能改变颜色时保留原绘制路径。其余嵌图（包括三维图、热图和超大系列）按输出分辨率合并同色区域生成路径。此类路径记录当前视角与像素细节，放大不会产生额外精度。最多 128 张嵌图、800 万像素、30 万矩形和 24000 个色组，输出上限 32 MiB。超限请减少输出尺寸或选原生 SVG。

### 图内编辑、公式与动画

启用“图内编辑”后单击图题、坐标轴标题、图例名称或标注文字，回车或移开焦点提交，Esc 取消。数据系列按图种显示属性，长数组每页 100 项，可跨页编辑后统一应用。多页数组增删项、二进制编码数据和复杂嵌套结构可在 JSON 面板修改。

将整个标签写作 `$E=mc^2$` 等 TeX 表达式，扩展按需加载随包 MathJax 并使用 SVG 排版，支持基础和 AMS 命令。外部宏包加载关闭。有效果的标签取决于原生图种，三维图 WebGL 文字不具备全部 SVG 排版能力。

图表包含帧时可使用“播放”和“停止”。内置播放结束或停止后回到初始数据，播放期间请先停止再修改或保存。原生动画参数也可以在 JSON 的按钮和滑块中设置。

可在 `config` 中设置 `scrollZoom`、`doubleClick`、`doubleClickDelay`、`showAxisDragHandles`、`showAxisRangeEntryBoxes`、`showTips`、`displayModeBar`、`editSelection`、`typesetMath`、`plotGlPixelRatio`（1–2）。例如 `{"scrollZoom":true,"displayModeBar":true}` 可打开滚轮缩放并常显工具栏。

### 地理数据与插图

- `scattergeo`、`choropleth` 使用本地 TopoJSON，可选全球、美国、欧洲、亚洲、非洲、北美、南美、南极洲、大洋洲，分辨率可取 110 或 50。区域图也可提供内嵌 GeoJSON。地图来自 [Plotly.js 对应版本的地理数据](https://github.com/plotly/plotly.js/tree/v4.4.0/topojson)，使用联合国和 Natural Earth 数据。底图用于数据可视化，边界与名称以来源为准。
- `scattermap`、`densitymap`、`choroplethmap` 使用本地 MapLibre 空白底图。省略底图样式或设置 `white-bg`，可调整中心、缩放和视角。使用圆形点、线或填充区，以 `hovertext` 标记位置。可按上方“网络资源和在线底图”步骤接通在线底图。此模式未开放文字标记、聚类、更新菜单、滑块及数据帧。
- 图像系列和布局中的 `images` 可使用 Base64 内嵌的静态 PNG、JPEG、WebP。每张编码文件最多 8 MiB，单边最多 4096 像素，每图表总计不超过 4096² 像素。网络图片请通过“网络”导入，保存时内嵌。

### 误差和置信区间

以下完整 JSON 可导入，示例数据为三次不同电流下的读数。误差为与中心值的距离，`array` 指向正方向，`arrayminus` 指向负方向。

```json
{
  "data": [{
    "type": "scatter", "mode": "markers", "x": [1, 2, 3], "y": [2.1, 4.1, 6.2],
    "error_y": {"type": "data", "symmetric": false, "array": [0.2, 0.1, 0.3], "arrayminus": [0.1, 0.2, 0.2]}
  }],
  "layout": {"xaxis": {"title": {"text": "I (mA)"}}, "yaxis": {"title": {"text": "U (V)"}}}
}
```

绘制置信带时先按横轴排序，在相同 X 上依次绘制下界和上界，给上界设置 `fill: "tonexty"` 和半透明 `fillcolor`。首页标定示例以最小二乘直线和 6 个自由度的 t 分布计算均值的逐点 95% 置信区间，测量误差棒另行给定。示例生成后保存的是数据数组，修改测量点不会自动重新拟合。绘图前请确认误差是标准差、标准误还是特定置信水平下的区间。

## 模型与当前实例

| 目标 | 工具与行为 |
| --- | --- |
| 属性查询 | `list_plot_types` 列出图种。`describe_plot_attributes` 按 `scope` 和 `path` 分页查阅随包原生属性、枚举值和默认值。如 `{"scope":"scatter","path":["error_y","type"]}`。查询布局用 `layout`，数组成员省略索引。实际可用选项受离线规则约束。 |
| 创建 | `create_plot` 接收文档 `title` 和原生 `data`、可选的 `layout`、`frames`、`config`。图中标题用 `layout.title.text`。 |
| 已保存文档 | `list_documents`、`open_document`、`read_document` 查找、打开和读取版本。超过 16 KiB 时读取只返回引用和大小。用 `read_plot` 加 `id` 分页，`update_plot` 加 `id`、`expectedRevision`、`patch` 原子修改。 |
| 当前草稿 | 宿主授权后用 `plot_snapshot` 读取当前实例摘要与内容戳，`plot_query` 读取未保存数据，`plot_apply` 应用一批修改，`plot_save` 保存。修改和保存分别使用当前 `documentId`、新读到的 `baseContentStamp` 和唯一 `operationId`。副本使用 `mode: "copy"`。 |
| 发送与历史 | 支持相应协议的宿主可调用 `prepare_context` 提交输入、同步有界摘要。创建与打开文档的历史回执固定到相应保存版本，大图通过授权历史读取恢复。只读卡片不提供当前实例写入。已关闭的未保存草稿和撤销栈不会恢复。 |

查询示例为 `{"path":["data",0,"y"],"offset":0,"limit":100}`。用 `mode:"keys"` 先了解结构。数组使用从零开始的下标，字符串按 Unicode 码点分页。默认每页 25 项，最多 1000 项，查询内容不超过 64 KiB，超限时缩小范围或深入路径。跨页核对版本，当前实例另核对 `generation` 和 `editVersion`。首次查询需读取完整图表。服务端可复用最近一份不超过 8 MiB 的文档，读取前核对版本及更新时间，空闲 30 秒后释放。

对于 Plotly.py 的 `dtype`、`bdata` 数组对象，指定 `mode:"decoded"` 按行优先展开后读取数值，同时返回类型和形状。非有限数以字符串 `NaN`、`Infinity`、`-Infinity` 返回。导入带在线地图默认项的模板会移除这些默认项。

修改示例为 `{"operations":[{"op":"set","path":["data",0,"name"],"value":"A"}]}`，作为 `patch` 传入。每批最多 100 步。可用 `append` 追加数组，`remove` 删除已有项，`set` 设置已有父对象下的字段或用空路径替换整图。当前实例应用成功后仍要保存。遇到冲突或未确认结果时先重新读取并核对，避免重复写入。

## 运行边界与许可

扩展图标取自 [Plotly 官方品牌素材](https://plotly.com/brand-guidelines/)中黑、白两版横向标识的图形部分。标识归 Plotly 所有。本扩展由第三方开发。

- 使用 [Plotly.js strict 发行包](https://github.com/plotly/plotly.js/tree/v4.4.0/dist) 和本地中文语言包，提供 48 种系列的示例和编辑入口。可查阅[原生属性](https://plotly.com/javascript/reference/)和[导出格式](https://plotly.com/javascript/static-image-export/)。图表本身不会自动执行脚本或打开链接。原生绘图引擎可能忽略不适用的属性，结构校验无法保证所有组合均可绘制。
- 单文档及输入文件各限 64 MiB，最多 256 个系列、500 帧、32 层嵌套，单个数组最多 200 万项。宽高各 10–4096 px，网格每边最多 32，显式分箱数、等值线数和刻度数最多 1000。三维及部分大数据图需要 WebGL，渲染成本取决于点数、图层及显卡；密集散点可选择 `scattergl`。建议先聚合或抽样再绘制大数据。
- 文档和历史版本保存在宿主分配的插件数据目录。备份前请停止服务并复制完整数据目录。源文件访问仅接受宿主授权，浏览器资源由本地回环服务提供，运行不依赖公共 CDN。
- 扩展适配代码与 MathJax 使用 Apache-2.0，Plotly.js 与 QuickJS 使用 MIT。版本信息和许可见包内 `dist/THIRD_PARTY_NOTICES.json` 与 `dist/licenses/`。
