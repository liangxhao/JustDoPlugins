# 离线构建与交付

本文覆盖 `plugins/extensions/` 中已注册 MCP App 的原生扩展。桌面伴随插件使用[独立构建与打包分支](desktop-companion-builds.md)，其产物结构不适用下文 MCP App 清单。其他类型的独立插件尚未提供构建与打包流程，分类见[插件分类与列表](../plugins/README.md)。

## 准备条件

准备机使用 Node 24.16.0 及以上的 24.x 版本。依赖精确版本、下载地址与完整性由根目录 `package-lock.json` 锁定。
下载使用 npm registry `https://registry.npmjs.org/`，内网环境可使用已经准备好对应版本的镜像或缓存。

类型检查需要匹配各插件所选能力的 OpenClaw 公开 SDK 声明，包含 Knowledge Wiki 原生工具 v2 上下文的当前全仓验证使用 2026.10.7，具体兼容约束见各插件说明。默认读取 `node_modules/openclaw/dist/plugin-sdk`；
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

首次准备依赖需要可访问所配置的 registry，或者已有完整的 npm 缓存；离线运行不等于准备机首次安装依赖也无需下载。
构建和运行均不依赖宿主源码。
App 列表由仓库注册自动发现；`npm test` 包含 App 规范检查，`npm run pack:apps` 打包前再次执行该检查。源码指纹或产物哈希不匹配时须重新构建，不能交付旧产物。

## 产物目录

| 路径（相对仓库根目录）            | 用途                                                     |
| --------------------------------- | -------------------------------------------------------- |
| `plugins/extensions/<name>/dist/` | 单个扩展的编译产物，包括静态页面、服务、完整性清单与许可 |
| `dist/plugins/extensions/<name>/` | 干净的扩展交付目录，可直接导入                           |
| `dist/archives/extensions/`       | 每个扩展的 `.tgz` 压缩包与 `SHA256SUMS`                  |

压缩包文件名由各插件 `package.json` 中的包名和版本生成，实际交付文件及校验和以 `dist/archives/extensions/` 为准。

每个交付目录包含包信息、原生清单、编译后的 `dist/extension.cjs`、原生声明的 `skills/`、完整 `dist/`，以及从 `docs/plugins/extensions/<name>/README.md` 复制的详细使用说明。
JS、CSS、WASM 和字体内嵌于 `dist/app.html`；`dist/server.cjs` 是无 npm 运行依赖的 stdio 服务。
Perspective 另带 `dist/validation-worker.mjs`、`dist/perspective-js.wasm` 和 `dist/perspective-server.wasm`，用于持久化前的真实引擎校验。构建按锁定的公开 Node 发行包迁移资源路径，使用兼容的 wasm32 引擎；这些文件必须随完整目录一起交付，不能只复制服务入口。
`dist/licenses/` 和 `dist/THIRD_PARTY_NOTICES.json` 按实际打包依赖及其版本保留第三方许可。

Knowledge Wiki 将二维 SVG 界面、受限格式提取器和 PDF.js 的文字引擎/Worker/CMap/字体/WASM/ICC 及许可文件一并构建，不需要公网资源或运行时下载。PDF Worker 阻止加载包外可选 Canvas 模块，文字路径无需该模块；准备阶段依赖树与运行包内容分别核验。原件与知识库属于运行数据，不进入交付包。其固定库、容量、解析与证据边界以插件详细说明为准，OCR 和图表理解仍需宿主实际能力。

交付包不含开发依赖、公共源码、测试或仓库专用的 `mcpApp` 注册字段，复制到另一台机器后仍可独立导入。
运行使用宿主提供的 Node 24，不使用 `npx`、不访问 registry、不执行安装脚本或首次启动资源下载。

## 离线验收

离线可用以最终交付包在禁止公网、干净状态和空缓存下首次启动并完成业务流程为准。准备阶段允许下载锁定的依赖，运行阶段不能依赖准备机缓存、源码仓库或开发依赖。

- 将独立交付目录或解压后的包放入隔离环境，验证打开、核心操作、保存/导出及重开；按插件实际支持的能力执行。
- 同时检查浏览器与 MCP 进程的网络行为。主动请求公网即判失败，即使请求被拦截后界面仍能显示。
- JS 动态 chunks、Worker、WASM、字体、格式解析器及所需 schema 均从包内提供，不能依赖先前联网形成的 Service Worker 缓存。
- 检查引擎的默认联网行为，包括扩展自动下载、在线校验、公共包索引回退和远程资源引用；未实现候选的资源与接入限制见[计划与调研](../plans/README.md)，实际交付范围以插件详细说明为准。
- 记录插件版本、上游版本、包哈希、所测格式和实际结果；上游支持本地部署不等于本插件已经完成交付验收。

插件若另有内网 API 请求能力，单独记录其允许目标和连接要求；本地文档查看及数据计算仍需独立通过离线验证。模型推理服务的内网部署由接入环境保证。

## 分发与安装

使用[Extensions 列表](../plugins/extensions/README.md)选择需要的扩展，将对应的交付目录或压缩包带入目标环境。
原生清单声明附带 MCP，由 OpenClaw 管理相对安装路径、服务启停和进程；分发时使用 `extension` 类型。
安装后的使用方法见[安装与使用](../guides/install-and-use.md)。本仓库不提供自动上架 Provider。

构建指纹覆盖界面、服务、原生入口、校验器构建及附带 Skill；测试、打包和启动核对完整清单中全部资源的 SHA-256，包括离线校验器与 WASM，用于检测不完整或被修改的资源。
分发方仍需对整个交付包提供可信哈希或签名，包内清单不能充当来源认证。
`SHA256SUMS` 可用于核对传输前后的压缩包是否一致。

卸载扩展不自动删除用户文档；备份时先停用服务，再复制整个数据目录，包括 SQLite WAL。
数据位置和并发约定见[架构与隔离边界](architecture.md)，插件特有的数据与能力限制见各插件详细文档。
发布前还需完成[宿主集成验收](testing.md)。
