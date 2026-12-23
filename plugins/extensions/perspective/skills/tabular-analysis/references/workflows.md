# Perspective 工作流程与参数示例

按宿主发现的工具 schema 调用。示例中的列名和面板 ID 请换成用户数据及当前分析中的实际值。

## 创建、导入或打开

- 有非空记录数组时，用 `analyze_data({title, rows, schema?, config?, workspace?})` 创建分析，取得保存引用和编辑器入口。已有文档可用 `list_documents` 查找 ID，需要打开时用 `open_document({id})`。
- 有实际文件内容时，用 `import_analysis` 创建分析，取得保存引用和编辑器入口。提供 `title` 和 `format`，并在 `text` 和 base64 `blob` 中选一项。`format` 支持 `json`、`columns`、`ndjson`、`csv`、`tsv` 和 `arrow`，Arrow IPC 使用 `blob`。JSON 支持记录、等长列数组、完整分析文档和包含 `nodes` 与 `edges` 的图谱。省略初始配置和工作区时，图谱会自动生成节点、边和可选的元数据面板。
- 宿主授权当前视图分段读取工作区文件。已保存的大文档可按 ID 用 `read_analysis` 分页读取。源文件只读，分析可另存副本。JSON 可切换原文视图，查看原文时暂停分析编辑。
- 文件输入与规范化文档各限 64 MiB，最多 5000 行和 100 列。Arrow 预检的累计展开上限为 256 MiB。声明 `integer`、`date` 或 `datetime` 前先确认源值与类型匹配。`integer` 为有符号 32 位整数，日期用 `YYYY-MM-DD`，日期时间用带时区的 ISO 格式。

## 选择图表和计算

- 需要核对源记录、字段及细节时用 `Datagrid`。按类别比较时可查 `X Bar` 或 `Y Bar`，趋势可查 `Y Line`，两组数值之间的关系可查 `X/Y Scatter`。先按实际的有序列角色、分组和分割要求确认可用字段。
- 用 `Box` 比较数值分布。用表达式或偏移为 0 的 `lag` 窗口复制同一数值列，生成四个别名。按中位数、下四分位、上四分位、下须、上须选列，分别指定 `median`、`q1`、`q3`、`min`、`max`。在 `Y Area` 等支持的图中，用 `plugin_config.facet_mode: "ridge"` 按 `split_by` 绘制山脊。用 `Y Line` 与 `plugin_config.line_shape: "step-after"` 在采样点之间保持水平值。
- `inspect_analysis` 查询已保存的 `id` 或待验证的 `data`，两者二选一。当前视图用 `analysis_inspect({kind:"style", panelId, plugin, column, section, search})`，按需提供面板、目标图表及列。`section` 可选 `styles`、`expressions`、`windows`、`configuration` 或 `all`。以插件返回的选项和值域为准。
- 配置字段使用 `group_by`、`split_by`、`columns`、`filter`、`sort`、`aggregates`、`expressions` 和 `windows`。过滤条件采用 AND。需要 OR 时先用版本匹配的表达式帮助构造布尔计算列，再筛选该列为真。点击联动使用源表列，私有表达式列可在面板内部使用。

下面的补丁更新已有的概览面板。`panelId` 放在 `analysis_apply` 的 `patch` 内。

```json
{
  "panelId": "overview",
  "config": {
    "group_by": ["部门"],
    "columns": ["金额"],
    "aggregates": { "金额": "sum" },
    "plugin": "Y Bar"
  }
}
```

单面板修改通过 `patch.config` 提交，数组字段整体替换，省略字段保留。通过 `analysis_inspect({kind:"workspace"})` 读取实际面板 ID 与完整未保存配置。调整布局、当前面板、配色或 `global_filters` 时只补丁所需字段。

下面的 `workspace` 参数可随新分析一同提交。

```json
{
  "panels": {
    "overview": {
      "title": "部门汇总",
      "plugin": "Y Bar",
      "group_by": ["部门"],
      "columns": ["金额"],
      "aggregates": { "金额": "sum" }
    },
    "detail": {
      "title": "明细",
      "plugin": "Datagrid",
      "columns": ["部门", "金额"]
    }
  },
  "activePanel": "overview",
  "masters": ["overview"],
  "layout": {
    "type": "split-layout",
    "orientation": "horizontal",
    "sizes": [1, 1],
    "children": [
      { "type": "tab-layout", "tabs": ["overview"] },
      { "type": "tab-layout", "tabs": ["detail"] }
    ]
  }
}
```

`workspace.panels` 是完整面板集合，向已有分析增加面板时从实际工作区取出现有配置并保留仍需使用的面板。最多 8 个面板共用一张源表，省略 `table` 绑定。用稳定 ID 维护 `layout`、`activePanel` 和 `masters` 的引用。存在 `workspace` 时，顶层 `config` 是当前面板的兼容镜像，修改实际工作区中的配置。

## 查询结果及修改源记录

- `analysis_inspect({kind:"source",offset,limit})` 读取当前源记录，`read_analysis({id,offset,limit,includeConfig})` 读取已保存的源记录。只需源记录时，可用 `includeConfig: false` 缩减结果。`analysis_inspect({kind:"selection",panelId})` 用来核对当前选区。
- 用 `analysis_query` 查询当前面板计算结果，包含当前联动筛选。用 `query_analysis` 查询已保存的面板结果。按 `offset`、`limit`、`columnOffset` 和 `columnLimit` 缩小查询范围。单次最多返回 100 行和 20 列、256 KiB。用 `hasMoreRows` 和 `hasMoreColumns` 判断是否要读取下一页，`__ROW_PATH__` 提供分组路径。
- `analysis_apply.patch.cells` 使用零起点的源记录行号和确切列名，先查当前源记录定位。`patch.append`、`patch.rows` 沿用当前列和类型。已保存文档的 `append_data`、`replace_data` 更新前先查最新 `revision`，替换后确认保留的配置引用仍有效。

## 保存、准备与导出

- 使用宿主为本轮和当前视图开放的 AppBridge 工具。`prepare_document({})` 提交活动分析中的输入并给出有界快照，在文档库或原文预览中返回 `status: no-target`。宿主支持文本同步时，`prepare_context({})` 会同步当前摘要，或在没有活动目标时清空旧摘要。在宿主确认清空后才返回 `status: no-target`。
- 文档库创建和修改成功后，凭返回的文档引用和 revision 确认保存。保存当前编辑器中的修改时，使用已获准的 `analysis_save`，传入 `documentId`、新 `baseContentStamp`、唯一 `operationId` 和可选的 `mode`。保存期间出现的新编辑可能仍为未保存。副本 ID 取自 `savedDocument.id`，当前视图可能仍停在源文件分析。同一次保存派发一次，结果丢失时读取状态和已保存文档核对。
- 用户可在编辑器的导出菜单下载当前面板结果或图表 PNG。要保留源数据和全部工作区配置，选择完整分析 JSON，可重新导入。按实际下载结果确认文件已导出。
