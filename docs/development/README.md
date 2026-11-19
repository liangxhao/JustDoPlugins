# 开发指南

总体方案：[个人领域知识库扩展设计](knowledge-wiki-design.md)，涵盖资料积累、主题Wiki、知识查询、图谱与多Agent实施边界；当前实现能力见[插件详细说明](../plugins/extensions/knowledge-wiki/README.md)。

配套设计：[知识组织、查询与跨插件协作](knowledge-wiki-scenarios.md)，明确知识组织、查询证据与下游独立插件的协作边界。

对标与验收：[Knowledge Wiki 业界对标](knowledge-wiki-benchmark.md)，保存活跃上游的来源、能力差距与验证要求。

本仓库按 `extensions`、`skills`、`mcp-servers`、`hooks` 四类管理 OpenClaw 插件，使用 npm workspaces 统一管理需要 npm 包的插件依赖。以下路径以仓库根目录为基准，所有命令从根目录执行。

## 环境准备

以下 SDK、构建和浏览器要求适用于当前 extensions 中附带 MCP App 的扩展。其余三类目前只有目录与文档入口，具体开发和交付流程随实际实现补充。

- Node 24.16.0 及以上的 24.x 版本，版本选择见根目录的 `.nvmrc`。
- 依赖版本由根目录 `package-lock.json` 锁定，使用 `npm ci` 安装。
- 类型检查需要匹配各插件所选能力的 OpenClaw 公开 SDK 声明；包含 Knowledge Wiki 原生工具 v2 上下文的当前全仓验证使用 2026.10.7，具体兼容约束见各插件说明。默认使用 `node_modules/openclaw/dist/plugin-sdk`，也可通过 `OPENCLAW_SDK_ROOT` 指向实际的 `dist/plugin-sdk` 目录。
- SDK 不随本仓库依赖自动安装，只用于开发类型检查，不复制到插件交付包。
- 浏览器验证使用已安装的 Chrome，不在测试启动时下载浏览器。

运行、构建和打包不依赖宿主源码或固定的宿主目录。准备与离线交付步骤见[离线构建与交付](offline-delivery.md)。

普通扩展无需实现交互界面。需要 MCP App 时，先按[MCP App 开发与宿主接入](mcp-app-development.md)选择能力，再用[接入 checklist](mcp-app-checklist.md)核对身份来源、界面显示及所选入口。

## 目录与开发流程

```text
openclaw-plugins/
├── plugins/                 # 按独立安装与交付类型分类
│   ├── extensions/          # OpenClaw 原生扩展
│   │   ├── univer/          # 表格编辑、文件预览与写回
│   │   ├── perspective/     # 数据透视与图表
│   │   └── knowledge-wiki/  # 资料、整理批次、知识版本与关系图
│   ├── skills/              # 独立技能，当前暂无实现
│   ├── mcp-servers/         # 独立 MCP 服务，当前暂无实现
│   └── hooks/               # 独立事件钩子，当前暂无实现
├── shared/                  # 当前扩展共用的协议、服务与界面实现
├── scripts/                 # 类型检查、构建、打包入口
├── tests/                   # 自动测试、浏览器验证及测试宿主
├── docs/                    # 文档导航、开发指南和插件详细说明
├── dist/                    # 生成的交付产物（不提交）
│   ├── plugins/<type>/      # 可直接导入的独立插件目录
│   └── archives/<type>/     # 压缩包与校验和
└── test-results/ui/         # 浏览器截图与验证报告（不提交）
```

每个插件的源码与元数据集中放在 `plugins/<type>/<name>/`。分类按独立安装与交付单元确定，extensions 附带的 MCP 服务、MCP App、Skill 或 Hook 留在所属扩展目录。
当前扩展的包信息、原生清单、扩展入口和业务源码位于 `plugins/extensions/<name>/`；构建结果位于对应的 `dist/`，由打包脚本复制到交付目录。
根目录统一管理依赖锁、TypeScript 和格式配置，不在各插件中维护独立 lockfile。
四类目录下含 `package.json` 的插件自动加入 npm workspaces；纯文件 Skill 或 Hook 无需创建 npm 包。
本地代理工作记录 `.agent-tasks/` 不属于源码，不纳入版本控制。

开发命令从仓库根目录运行：

```sh
npm ci
npm run check
npm run build
npm test
npm run test:ui
npm run pack:apps
```

单独构建可运行 `npm run build -- univer`、`npm run build -- perspective` 或 `npm run build -- knowledge-wiki`。
测试和打包需要先构建；修改源码后应重新构建再验证。
离线依赖准备和 SDK 设置见 [离线准备](offline-delivery.md)。

### 新增插件

先从[插件分类与列表](../plugins/README.md)选择独立交付类型，再在 `plugins/<type>/<name>/` 添加源码和元数据，并在 `docs/plugins/<type>/<name>/README.md` 维护详细说明。需要 npm 依赖的插件使用根目录锁文件。

新增 extensions 插件时，在 `plugins/extensions/<name>/` 中添加包信息、清单、入口与说明。
MCP App 插件必须在包信息中注册 `mcpApp.contractVersion: 1`，实现本仓库的共享标题栏规范；发现 `app.ts` 而未注册时会报错。
当前构建与打包扫描 `plugins/extensions/`，自动发现其中注册的 MCP App，并另行处理桌面伴随插件；两种协议不能在同一包中混合声明。桌面伴随分支的准备、发现和交付限制见[独立构建](desktop-companion-builds.md)，不适用 MCP App 的共享标题栏检查。普通扩展没有这两类声明时不进入该流程。skills、mcp-servers、hooks 按各自入口组织，当前扩展流程不处理这些目录。
`npm test` 包含该规范测试，也可运行 `npm run test:apps` 单独排查。业务专有能力仍需增加相应测试。
只有确实被多个插件使用的实现才放入 `shared/`。

日常开发在 `dev` 分支进行，`main` 暂仅保留仓库简介。源码和锁文件纳入版本控制，依赖、构建产物、交付包和测试报告均由本地命令生成。

## 文档维护

根 `README.md` 仅介绍项目定位、总体结构和文档入口；文档导航位于 `docs/README.md`。
未实现方向的状态与取舍统一维护在 `docs/plans/README.md`，带核查日期的来源和选型分析放入 `docs/plans/research/`，不与已实现能力或开发规范混写。
四类插件导航位于 `docs/plugins/README.md`，类型列表位于 `docs/plugins/<type>/README.md`，每个插件的详细说明统一维护在 `docs/plugins/<type>/<name>/README.md`。
插件源码目录的 README 只保留简介和文档链接；`npm run pack:apps` 会将对应的详细说明复制为交付包根 README，离线使用时无需访问源码仓库。

新增插件或更改行为时，同步更新插件列表、对应详细说明及受影响的开发指南。
实现中的公开接口、支持范围与限制应在插件文档中说明，避免在多个入口重复维护。

## 继续阅读

- [App 插件与 SDK 开发](app-plugin-development.md)：SDK 选择、源码声明、Native/Main/Browser、纯展示与接入验收；当前无实际示例。
- [桌面伴随插件的独立构建](desktop-companion-builds.md)：独立协议的发现、工具准备、构建与打包；当前尚无此类插件。
- [架构与隔离边界](architecture.md)：MCP Apps、数据存储、并发与离线资源。
- [MCP App 开发与宿主接入](mcp-app-development.md)：界面协议、身份与来源、入口元数据、稳定回执和可选恢复。
- [MCP App 接入 checklist](mcp-app-checklist.md)：区分必需项、按需项和真实宿主验收。
- [MCP App 能力审查与接口约定](app-capabilities.md)：Univer 与 Perspective 的能力补齐、当前内容查询、修改确认及发送前准备。
- [实时文档准备与模型切换接入](live-editor-lifecycle.md)：可复用准备协议、来源/运行/资源边界及模型切换回归用例。
- [后续计划与调研](../plans/README.md)：轻量 MCP App 的建议验证项、条件候选、暂缓专项与来源证据。
- [测试与验收](testing.md)：自动测试、浏览器验证、状态保留、历史投影与权限验收。
- [插件分类与列表](../plugins/README.md)：四类插件的范围、当前实现与文档入口。
