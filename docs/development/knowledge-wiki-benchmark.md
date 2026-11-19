# Knowledge Wiki 业界对标与验收

核验日期：2026-10-30。对标范围是个人知识的积累、组织、查询、维护与图谱探索；模型账户、浏览器、调度和执行事实由宿主提供。对标行为不代表复制整个应用，也不代表已达到这些项目的全部能力。

## 参考项目与证据

Star 与最后推送时间来自当天 GitHub 仓库 API 快照，最后推送不等于发布版本；后续查询可能变化。

| 项目 | Star 快照 | 最后推送（UTC） | 参考能力 |
| --- | ---: | --- | --- |
| [LLM Wiki](https://github.com/nashsu/llm_wiki) | 21,142 | 2026-10-21 | 持久 Wiki、用途/规则、Ingest/Query/Lint、来源追溯和图谱探索 |
| [LightRAG](https://github.com/HKUDS/LightRAG) | 40,418 | 2026-10-27 | 关系图的布局、聚焦和交互，知识与来源结合的检索思路 |
| [Cognee](https://github.com/topoteretes/cognee) | 32,893 | 2026-10-29 | 面向 Agent 的持久知识与图谱、证据上下文和摄取恢复 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | 258,435 | 2026-10-29 | 宿主 Agent 维护互联知识、先查再写与定期知识检查的工作流 |

具体行为以源码和公开说明核对：[LLM Wiki 图谱](https://github.com/nashsu/llm_wiki/blob/main/src/lib/wiki-graph.ts)、[图谱检索](https://github.com/nashsu/llm_wiki/blob/main/src/lib/graph-relevance.ts)、[LightRAG 图谱界面](https://github.com/HKUDS/LightRAG/blob/main/lightrag_webui/src/features/GraphViewer.tsx)、[Hermes 当前官方 Wiki Skill 文档](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/skills/bundled/research/research-llm-wiki.md)。旧 Hermes `skills/research/llm-wiki/SKILL.md` 地址在本次核验时为 404，不能沿用旧链接作为当前实现证明。

这些项目的部署成本和权限架构不同。本文借鉴其产品行为；没有将其完整后端、模型运行时或聊天记录引入扩展，也没有未经许可审核复制其源码。图谱距离、聚类和关系类型均不能替代事实证据。

## 从 0.2 到本轮的差距

| 目标 | 0.2 状态 | 本轮改进与验收 |
| --- | --- | --- |
| 真实资料摄取 | 多格式归档，有限 Office 解析；PDF 需外部解析；原件 8 MiB | 内建离线 PDF 文字提取，物理页定位、无字/加密/失败/部分提取可见；原件 32 MiB、库逻辑容量 1 GiB |
| 持续知识组织 | 固定批次、证据和审核回执 | 持久用途与基础规则，CAS 保存；新批次固定当时规则，旧批次不被后续设置改写 |
| Wiki 间可导航 | 图上有显式关系，正文缺少关系入口 | 当前文章入/出关系与反向导航；使用与图谱相同的显式关系，不能冒充历史关系或由标题猜身份 |
| 知识维护 | 仅展示来源和整理状态 | 缺引用、疑似同标题、孤立主题、已声明矛盾、更新原件和待提取检查；完整库计算、分页返回、只读不自动修改 |
| 图谱探索 | 基础布局、节点选择和拖动 | 稳定位置、清晰图例、邻域聚焦、缩放与适配；320px、键盘、主题/尺寸变化与 reduced-motion 均验证 |
| 宿主 Agent 接入 | 授权下载导入、标准消息、Skill、同库隔离探针 | 保留公开 SDK 和标准 MCP，新增维护工具供原 Agent 使用；不复制宿主聊天/运行事实 |

## 对标边界

当前搜索是有界本地字面检索，由宿主 Agent 拆分问题、换关键词并沿显式关系查证。尚无 embedding 向量检索、自动语义别名合并、自动事实判断、知识时效判定或大规模 GraphRAG 质量基准；不能宣传为已经具备这些能力。

当前关系来自已保存的显式 `related`、`supports`、`contradicts` 与来源引用；本轮不按 `[[标题]]` 自动绑定第一个同名页面，也不生成无出处的实体或装饰关系。关系导航服务当前知识，历史文章和证据仍按其原版本读取。

PDF 支持文字与物理页，不等于 OCR、版面/表格/公式/图表理解。扫描件、复杂多栏和提取遗漏需要宿主实际解析补充。32 MiB 是有界原件接收能力，不能声称所有大型 PDF/PPT 均可处理。Worker 的 V8 heap 限额不是进程总内存硬上限，另以输入、页数、输出、并发和硬截止限制资源。

每日任务必须由宿主真实配置和执行。App 消息接收可能只是草稿，不是 Agent 开始或完成的回执；本轮不因安装插件就声称已经启用无人值守采集。报告、PPT 和书籍由其他工具消费固定知识证据完成。

## 交付验证要求

类型检查、构建、相关回归和真实浏览器验证完成后，独立 agent 交叉检查非本人实现部分，主 agent 核对最终差异。图谱验证实际交互、结束状态和清理；PDF 验证包内资源、真实页码、失败/取消/超时以及禁止公网，不以截图或模拟解析代替。

最终压缩包须在隔离源码、空缓存、禁止公网的环境完成首次启动及核心流程，保留包哈希与验证结果。公开 CLI/SDK 的隔离注册或合成调用只能证明对应接口，不替代真实宿主权限签发、配置刷新、消息发送后的 Agent 执行和每日任务验收。
