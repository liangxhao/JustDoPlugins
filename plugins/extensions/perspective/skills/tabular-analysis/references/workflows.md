# Perspective 工作流程与参数示例

参数示例用于说明调用结构。替换为用户的真实列名、目标 ID、引用和内容戳，再按发现的工具 schema 调用。

## 创建、导入或打开

- `analyze_data({title, rows, schema?, config?, workspace?})` 适用于已经拿到非空记录数组的任务。创建分析后使用返回的文档引用。需要打开已有文档时用 `open_document({id})`，用 `open_editor` 进入文档库。
- `import_analysis` 适用于需要按数据格式解析的输入。`format` 为 `json`、`columns`、`ndjson`、`csv`、`tsv` 或 `arrow`，`text` 和 base64 `blob` 二选一，Arrow IPC 使用 `blob`。普通 JSON 支持记录数组、等长列数组和完整分析文档。顶层含 `nodes` 和 `edges` 的图谱会生成节点、边和可选的元数据面板。
- `preview_file` 由宿主通过 App-only 文件入口调用，使用实际授权的 `openclaw-file://` 资源。原文件按只读打开。可分析的 JSON 文件可切换原文视图，原文异常回退和主动查看原文都没有分析编辑目标。`import_analysis` 用于创建分析，会校验合法格式和数据结构。
- 输入与规范化文档最多 2 MiB、5000 行和 100 列。声明 `integer`、`date` 或 `datetime` 前先确认源值与类型匹配。`integer` 为有符号 32 位整数，日期用 `YYYY-MM-DD`，日期时间用带时区的 ISO 格式。

## 选择图表和计算

- 需要核对源记录、字段及细节时用 `Datagrid`。按类别比较时可查 `X Bar` 或 `Y Bar`，趋势可查 `Y Line`，两组数值之间的关系可查 `X/Y Scatter`。先按实际的有序列角色、分组和分割要求确认可用字段。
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
- `analysis_query` 和 `query_analysis` 读取指定面板按实际筛选、分组、聚合和透视执行后的结果。当前分析结果包含当前联动状态。按 `offset`、`limit`、`columnOffset`、`columnLimit` 调整窗口。单次最多 100 行和 20 列，结果还受 256 KiB 限制。检查 `hasMoreRows` 和 `hasMoreColumns`。`__ROW_PATH__` 是分组路径。
- `analysis_apply.patch.cells` 使用零起点的源记录行号和确切列名，先查当前源记录定位。`patch.append`、`patch.rows` 沿用当前列和类型。已保存文档的 `append_data`、`replace_data` 更新前先查最新 `revision`，替换后确认保留的配置引用仍有效。

## 保存、准备与导出

- `prepare_document({})` 提交活动分析中的输入并给出有界快照，在文档库或原文预览中返回 `status: no-target`。宿主支持文本同步时，`prepare_context({})` 会同步当前摘要，或在没有活动目标时清空旧摘要。在宿主确认清空后才返回 `status: no-target`。
- `analysis_save` 接收 `documentId`、`baseContentStamp`、唯一 `operationId` 和 `mode`。保存期间出现的新编辑可能仍为未保存。副本的 ID 取自 `savedDocument.id`，当前视图可能仍停在源文件分析。同一次保存派发一次，结果丢失时读取状态和已保存文档核对。
- 在界面使用导出菜单可下载当前面板结果或完整分析文档。CSV、JSON 等结果导出受当前面板配置影响，完整分析 JSON 包含源数据和工作区。按实际下载结果确认导出，使用 `analysis_save` 确认的是文档库中的保存状态。
