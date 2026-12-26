# 构建与交付

本文覆盖 `plugins/extensions/` 中已注册 MCP App 的原生扩展。桌面伴随插件使用[独立构建与打包分支](desktop-companion-builds.md)，其产物结构不适用下文 MCP App 清单。其他类型的独立插件尚未提供构建与打包流程，分类见[插件分类与列表](../plugins/README.md)。

## 准备条件

准备机使用 Node 24.16.0 及以上的 24.x 版本。依赖精确版本、下载地址与完整性由根目录 `package-lock.json` 锁定。
下载使用 npm registry `https://registry.npmjs.org/`，内网环境可使用已经准备好对应版本的镜像或缓存。

Plotly 构建还需要匹配版本的 [Plotly.js 上游仓库](https://github.com/plotly/plotly.js) 中的 `dist/plot-schema.json` 和 `topojson/dist/` 下的 18 个地图 JSON。构建脚本按锁定的 strict 包版本从对应标签获取缺失文件，按 `plugins/extensions/plotly/build.mjs` 和 `plugins/extensions/plotly/topology.json` 核对 SHA-256。离线准备时将这些文件按原文件名平铺到 `dist/sources/plotly/<version>/`，或从联网准备机复制整个缓存目录。浏览器只在需要时加载随包脚本、公式和对应地图。属性索引仅供 MCP 查询。

类型检查需要匹配各插件所选能力的 OpenClaw 公开 SDK 声明，具体兼容约束见各插件说明。默认读取 `node_modules/openclaw/dist/plugin-sdk`；
如果 SDK 在其他位置，在执行命令前设置 `OPENCLAW_SDK_ROOT` 指向实际的 `dist/plugin-sdk` 目录。
脚本不会自动下载 OpenClaw。App 规范测试、界面验证及打包前检查均需要准备机已安装 Chrome，不会在测试时下载或因缺失而跳过。

## 构建流程

从仓库根目录执行：

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run build
npm test
npm run test:ui
npm run pack:apps
```

首次安装依赖使用所配置的 registry 或完整的 npm 缓存。构建会把运行所需的资源随包交付。
构建和运行均不依赖宿主源码。
App 列表由仓库注册自动发现；`npm test` 包含 App 规范检查，`npm run pack:apps` 打包前再次执行该检查。源码指纹或产物哈希不匹配时须重新构建，不能交付旧产物。

## 产物目录

| 路径（相对仓库根目录）            | 用途                                                     |
| --------------------------------- | -------------------------------------------------------- |
| `plugins/extensions/<name>/dist/` | 单个扩展的编译产物，包括静态页面、服务、完整性清单与许可 |
| `dist/plugins/extensions/<name>/` | 干净的扩展交付目录，可直接导入                           |
| `dist/archives/extensions/`       | 每个扩展的 `.tgz` 压缩包与 `SHA256SUMS`                  |

压缩包文件名由各插件 `package.json` 中的包名和版本生成。以本次生成的 `dist/archives/extensions/SHA256SUMS` 为交付清单，较早的打包结果可能仍留在旧输出目录中。

每个交付目录包含包信息、原生清单、编译后的 `dist/extension.cjs`、原生声明的 `skills/`、完整 `dist/`，以及从 `docs/plugins/extensions/<name>/README.md` 复制的详细使用说明。
JS、CSS、WASM 和字体内嵌于 `dist/app.html`；`dist/server.cjs` 是无 npm 运行依赖的 stdio 服务。
Perspective 另带 `dist/validation-worker.mjs` 及客户端、服务端、查看器和迁移 WASM，用于持久化前的真实引擎校验。构建按锁定的发行包定位这些 wasm32 资源，从同版本 npm 包的 source map 读取列与图表样式 schema。完整交付目录包含这些运行资源及许可。
Sculta 随包交付独立的 CLI 和 WASM 运行文件。打包时优先读取 `dist/sources/` 中已准备的同版本上游源码归档，缓存缺失时从固定地址获取并核对大小与校验和。离线打包机可以预先放入对应归档。安装包保留 `sources/`，引擎启动仅使用 `dist/` 下的运行文件。
`dist/licenses/` 和 `dist/THIRD_PARTY_NOTICES.json` 按实际打包依赖及其版本保留第三方许可。

交付包不含开发依赖、公共源码、测试或仓库专用的 `mcpApp` 注册字段，复制到另一台机器后仍可独立导入。
运行使用宿主提供的 Node 24，不使用 `npx`、不访问 registry、不执行安装脚本或首次启动资源下载。

## 交付验收

用最终交付包在无源码、空缓存且禁止公网请求的环境中首次启动，并完成核心操作。准备阶段可下载锁定依赖，运行阶段使用交付包内的资源。

- 将独立交付目录或解压后的包放入隔离环境，验证打开、核心操作、保存/导出及重开；按插件实际支持的能力执行。
- 同时检查浏览器与 MCP 进程的网络行为。主动请求公网即判失败，即使请求被拦截后界面仍能显示。
- JS 动态 chunks、Worker、WASM、字体、格式解析器及所需 schema 均从包内提供，不能依赖先前联网形成的 Service Worker 缓存。
- 检查引擎的默认联网行为，包括扩展自动下载、在线校验、公共包索引回退和远程资源引用；未实现候选的资源与接入限制见[计划与调研](../plans/README.md)，实际交付范围以插件详细说明为准。
- 记录插件版本、上游版本、包哈希、所测格式和实际结果；上游支持本地部署不等于本插件已经完成交付验收。

插件若另有内网 API 请求能力，单独记录允许的目标与连接要求。文档查看和数据计算按上述步骤独立验收。模型推理服务的部署由接入方负责。

## 分发与安装

使用[Extensions 列表](../plugins/extensions/README.md)选择需要的扩展，将对应的交付目录或压缩包带入目标环境。
原生清单声明附带 MCP，由 OpenClaw 管理相对安装路径、服务启停和进程；分发时使用 `extension` 类型。
安装后的使用方法见[安装与使用](../guides/install-and-use.md)。本仓库不提供自动上架 Provider。

构建指纹覆盖界面、服务、原生入口、校验器构建及随包 Skill。测试、打包和启动核对清单中所有资源的 SHA-256，用于发现缺失或被改动的文件。
分发方仍需对整个交付包提供可信哈希或签名，包内清单不能充当来源认证。
`SHA256SUMS` 可用于核对传输前后的压缩包是否一致。

卸载扩展不自动删除用户文档；备份时先停用服务，再复制整个数据目录，包括 SQLite WAL。
数据位置和并发约定见[架构与隔离边界](architecture.md)，插件特有的数据与能力限制见各插件详细文档。
发布前还需完成[宿主集成验收](testing.md)。
