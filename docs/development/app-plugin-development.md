# App 插件与 SDK 开发

本文面向带桌面伴随能力的 OpenClaw 扩展，补充源码组织、SDK 选择、清单、生命周期和验证要求。构建命令、回执和产物目录见[独立构建](desktop-companion-builds.md)。它与[标准 MCP App](mcp-app-development.md)是不同协议，不能互换清单、入口或验收结果。

## 状态与参考基线

2026-11-16 核对参考接入工程提交 `462591c38` 中的 App SDK、构建工具和应用插件运行契约。SDK 版本以所用包的元数据为准，接入方需提供匹配的发行包和运行环境。

本仓库目前只有桌面伴随插件的发现、类型检查委托、构建与打包适配，以及合成包回归；尚无实际开发示例，也未提供 SDK 源码或已锁定的 SDK 依赖。Univer、Perspective 是 MCP App，不能作为本协议的开发示例。以下接口说明是作者接入指南，不是本仓库业务能力或宿主验收通过声明。实际开发以交付方提供的匹配版本 npm 包、声明和运行环境为准。

## 选择协议与 SDK

| 包或协议 | 职责 | 使用条件 |
| --- | --- | --- |
| OpenClaw 公开 `plugin-sdk` | 原生扩展注册、认证请求、生命周期和公开运行能力 | Native 入口；版本必须与目标 OpenClaw 匹配 |
| `@modelcontextprotocol/ext-apps` | 标准 MCP Apps 的 AppBridge、工具及资源交互 | MCP App；不负责桌面 Main/Browser 贡献 |
| `@app-plugin/sdk` | 可信桌面伴随插件的 Native、Main、Browser 和纯展示契约 | 目标宿主实现插件所需的公开端口；按所用能力选择兼容的 SDK 版本 |
| `@app-plugin/build` | 独立检查、打包、主题 preset 和测试运行时安装 | 准备阶段显式安装兼容包及插件依赖 |
| `@runtime-services/sdk` | 所需通用原生执行、准入与资源协议的客户端 | 仅在业务确实依赖时声明；还需目标运行环境提供对应服务 |

App SDK 不是 OpenClaw SDK 的替代品，也不是所有 OpenClaw 宿主都必备的能力。npm 依赖存在、编译成功或 Main/UI hash 获批均不能证明 Native 获得可信安装身份、后台请求权限或托管执行能力。

参考 App SDK v1 要求 React/ReactDOM `^18.3.1` peer，浏览器使用宿主真实单例。不要将此条件推广到 MCP App，也不要自行打包另一套 React。运行环境若不匹配，应先解决 SDK 兼容性。

## 源码边界与声明

源码放在 `plugins/extensions/<name>/`。以下为目录规划，不是可运行示例；入口名称由包声明确定：

```text
plugins/extensions/<name>/
├── package.json
├── openclaw.plugin.json
├── app.plugin.json
├── LICENSE
├── index.ts                 # Native 源入口
├── host/main.ts             # Main 注册与业务协调
├── app/browser.tsx          # Browser 注册与交互
├── app/presentation.ts      # 可选，纯历史展示
├── skills/                  # 按原生清单声明
└── tests/                   # 插件业务测试及显式宿主集成配置
```

Native 不导入 Main/Browser；Browser 不导入 Node、Electron、Main 或宿主源码。公共 wire contracts 保持纯数据和无平台副作用。插件只经安装包 exports 消费 SDK，不解析兄弟仓库、宿主源码 aliases 或开发依赖缓存。

| 声明 | 必需内容与一致性 |
| --- | --- |
| `package.json` | 包版本、显式依赖、单个 `openclaw.extensions` 原生源入口、`app.main` 和 `app.browser`；可选 `app.presentation` |
| `openclaw.plugin.json` | OpenClaw 原生 ID、配置及所需公开能力；与应用清单身份一致 |
| `app.plugin.json` | `manifestVersion: 1`、`apiVersion: 1`、`id`、`version`、`nativePluginId`、`entries.main/browser`、`capabilities`、`commands`、`slots`；可选 `entries.presentation`、`native` 和 `data` |
| `LICENSE` | 插件许可；实际打包依赖的许可和版本也必须交付 |

`package.json.app` 指向源码；应用清单的 `entries` 描述产物入口，不要混写。应用版本与包版本一致，`id` 与 `nativePluginId` 一致。本仓库进一步要求 ID 匹配目录名称，仅接受小写字母开头、由小写字母/数字/连字符构成的目录名。命令与插槽必须在清单声明后由实际注册实现；未知声明、缺失入口及混用 `mcpApp` 会失败。

可选 `native: {defaultEnabled, userToggleable}` 只表达可信捆绑默认策略，外部包不能凭此自动启用。应用清单不是授权证明。

## 公开 SDK 入口

| exports | 用途 |
| --- | --- |
| `@app-plugin/sdk/contracts` | 清单、产物、状态、调用和事件的纯 wire contracts 及解析 |
| `@app-plugin/sdk/native` | 公开原生注册收据及绑定入口接入，构建器自动包装 Native |
| `@app-plugin/sdk/native-contract`、`native-profile` | 原生绑定与受支持执行格式契约 |
| `@app-plugin/sdk/main` | Main host、命令、提交与资源参与者、注册生命周期 |
| `@app-plugin/sdk/browser`、`browser-runtime` | Browser host、注册和显式运行端口 |
| `@app-plugin/sdk/application`、`metadata` | 草稿、文件、导航及只读产品元数据契约 |
| `@app-plugin/sdk/ui`、`rendering` | UI 组件与宿主渲染适配 |
| `@app-plugin/sdk/interactions`、`presentation` | 交互和会话/消息展示契约 |
| `@app-plugin/sdk/history-presentation` | 无 Browser runtime 的纯历史展示契约 |
| `@app-plugin/sdk/planning` | 纯规划策略解释与注入式读取，不授予执行许可 |
| `@app-plugin/sdk/data` | Native 校验并定位宿主准备的私有数据目录 |
| `@app-plugin/sdk/runtimes` | 解析并核验宿主发布的运行时描述，供需要兼容 Python 的插件使用 |
| `@app-plugin/sdk/resources` | 管理订阅、监听、计时器和支持取消的本地后台任务 |

这是职责索引；参数、返回值及可选成员以实际安装包的 `.d.ts` 为准。新增宿主原语应先扩展公开 SDK，不从宿主私有模块借用实现。

## Main 与 Native

Main 导出同步 `register(host)`，返回 `AppMainRegistration`，其中 `commands` 必填，其余参与者按需声明。`activate` 同步建立持久元数据协调，`onEnable(resources)` 同步建立当前业务 epoch 的监听，可返回清理函数。异步工作放在命令、删除准备或包变更预检中，不让注册成为未受管的后台任务。

Main 使用受控会话元数据/执行端口、实际数据库事务 facade、绑定 Gateway 请求端口，不保留宿主可变对象的副本。产品与插件数据需要同库原子性时使用实际提供的事务连接，不另建数据库模拟同一事务。原生历史和执行结果始终归 OpenClaw。

构建器包装 Native 入口，并在产物原生清单声明 `contracts.gatewayMethodDispatch: ["authenticated-request"]`。注册收据包含精确注册身份，宿主据此核对当前进程代次、产物绑定和权限。插件 ID、PID、路径或源码摘要单独都不能证明授权；注册摘要也不是实际执行的 ESM namespace 字节证明。不手工伪造收据或绕过可信安装要求。

提交参与者接收宿主绑定的 plugin、mode、epoch envelope，异步准备后和实际发送前重验目标。发送已派发后失联保留未知结果，不自动重发。资源参与者先扩展删除集合、取得所有 lease 并完成全部预检，再实施删除；失败或未知清理必须阻止删除。cleanup 不创建会话或发送新 turn，旧 hash 的清理实例不得发布业务命令或 UI。

需要宿主管理私有文件时，在 `data.directory` 声明 `managed-v1`。宿主准备原生状态目录中的 `plugin-data/<nativePluginId>/` 及所有权记录。Main 使用 `getPluginDataDirectory()`，Native 使用 `resolvePluginDataDirectory()`，两者读取同一目录。插件有同一状态根下的旧布局时，可在 `data.migrateLegacyDirectory.requiredFiles` 声明必需文件，由宿主在 Gateway 停止期间校验和迁移。

更新和停用保留私有数据，卸载时按宿主的所有权校验、用户选择和保留策略处理。使用 `data.retention: retain` 声明必须长期保留的执行回执时，宿主将保留策略写入所有权记录。宿主搬迁数据根时直接复制已停止写入的受管文件。旧产物的 `entries.relocation` 仅保留用于核对产物身份。

需要托管 Python 时，Main 通过 `getPythonRuntime()` 读取宿主当前发布的描述，Native 用 `@app-plugin/sdk/runtimes` 解析和核验。插件自行检查所需平台、版本和 ABI，并通过原有文件和执行授权使用该运行时。宿主未发布兼容描述时，界面应显示相关功能不可用。

## Browser 与纯展示入口

Browser 导出同步 `register(host)`，注册视图、模式、翻译和元数据投影，返回 `void` 或 disposer（不返回 Main 的注册对象）；异步任务观察 `host.signal`。可用插槽由清单与 SDK 共同限制：

`workspace.tab`、`plugin.settings`、`plugin.history`、`composer.mode`、`chat.action`、`session.summary`、`application.page`、`interactions.presentation`、`session.presentation`、`session.details`、`messages.presentation`。

这些是语义贡献槽位，不约定宿主菜单、窗口或 Tab 的实现。通过 `host.application` 请求草稿、文件、导航与元数据操作；历史由 `host.renderHistory` 挂载原生投影，不取得控制器或第二套 transcript。Composer 准备返回 `{prompt, input?}`，宿主补充并重验 owner/epoch；取消或旧回调不能清空新草稿或降级为普通发送。

持续发现可使用 `application.page` observer，不能依赖某个摘要视图恰好展开。元数据变化通过声明的展示通知报告，导航前核对当前会话和生命周期。

可选 presentation 入口仅导出 `presentation`，用于文本清洗、输入身份展示、精确镜像识别和双语词典。不导入 React、Main、Browser runtime，不取得命令、数据、导航或发送端口。普通 Browser 图同样不能导入 Main。

Main 的 `host.publishEvent` 与 Browser 的 `host.onEvent` 只传递有界瞬时元数据，由宿主绑定 ID/hash/epoch；事件不是持久历史、配置权威或执行终态。Browser `uiState.get/set` 用于当前 ID/hash 的有界 plain-data 草稿，不保存控制器、回调、token 或 transcript，也不触发恢复发送。

## 样式、资源与生命周期

使用构建器提供的 React 单例适配与 `@app-plugin/build/theme-preset`。Tailwind v3 utilities 禁用重复 preflight，并限定到插件样式边界；手写 CSS 使用独立命名空间。Portal 应使用 SDK 提供的上下文。样式作用域不是恶意 CSS 沙箱。新增动画仍遵守本仓库正常及 reduced-motion 两种设置下的行为要求。

业务 Browser 资源从准入的不可变 hash/epoch 路径发布；纯展示资源绑定获批 hash，独立于业务 epoch。Main 文件与 native binding 不向 Browser 发布。Worker、本地模块、字体及其他运行资产随包交付，禁止运行时公网回退。模块图和文件哈希检查不代替发布者认证。

订阅、计时器和本地后台任务绑定各自的资源作用域。Main 使用 `onEnable` 提供的作用域，Browser 使用 `host.resources`。作用域退休时释放资源，异步回调发布结果前核对当前业务寿命。插件可在 `beforePackageMutation()` 中等待自有任务结束及资源清理完成。

关闭、断线或换包使旧业务 epoch 失效，撤回视图、模式、监听和待完成回调。重新启用创建新 epoch，不自动重开对话框或重放请求。独立纯历史展示按仍安装且获批的精确 hash 管理，不依赖业务 epoch：关闭或临时断线时可保留，真正卸载、选包替换或身份未知时撤回；它的存在或快照 `installed: true` 均不证明 Native 已启用，不得恢复业务端口。同 ID/hash 下的草稿保留须通过 SDK 明确端口实现，真正卸载或换 hash 后不假定仍保留。

启停、更新和卸载由宿主通过 OpenClaw 的原生管理接口确认。更新前撤回目标业务，等待插件自有任务清理。原生确认包已提交且可以热应用后，宿主核对已安装产物、新 hash 的信任记录和当前 Native 注册，通过后才发布新的 Main/UI。原生要求重启、私有目录待准备或卸载时显式清理数据，分别沿宿主对应的受控停止流程。包变更结果未知时保留当前围栏，等待权威记录确认。

Main 是可信进程内代码，Browser 是同页面模块；SDK 的格式和生命周期门禁不构成恶意 JavaScript 隔离。外部代码审批需绑定确切 hash，并与 Native 能力审批分开。参考实现的正式安装包、其他平台和低信任隔离仍需独立验收，本仓库不继承其测试通过声明。

## 开发与验证顺序

1. 从交付方取得兼容的 SDK、构建工具及所需服务客户端包，审核许可和 exports，安装到根 workspace 并更新根锁文件。优先用真实打包 npm 输入验证，避免 workspace 链接隐藏漏包问题；不假定包已发布到公共 registry。
2. 按上表准备清单与入口，明确目标宿主实现的 SDK、React、Native trust 和业务运行能力。`OPENCLAW_SDK_ROOT` 只指向匹配的公开 `dist/plugin-sdk`，不指向宿主工程。
3. 按[独立构建](desktop-companion-builds.md)执行检查、构建和打包，保留完整 Native/Main/Browser、绑定文件、技能和许可。不要只交付 `app/`。
4. 插件业务测试使用自己的配置与 SDK-port fixtures；`@app-plugin/build/testing` 的 `installBrowserRuntime(runtime)` 只安装调用者提供的公开端口并返回 disposer，不提供授权或宿主行为模拟。需要真实宿主的测试显式配置 `APP_PLUGIN_HOST_ROOT`；未提供则报告未覆盖，提供错误路径应失败。生产代码不能使用该路径导入宿主源码。
5. 覆盖非法清单、未声明命令、旧 epoch、准备中关闭、未知发送、并发删除、清理失败、换 hash 及资源销毁。UI 检查应实际运行 Browser 注册和撤回；MCP App 的 `test:apps` 不适用于该协议。选用受管数据或热更新时，另核对新旧注册交接、私有数据保留以及旧回调撤回。
6. 发布前用最终完整包、隔离源码、空缓存和禁止公网环境验证首开、启停、核心流程及资源请求，再由接入方完成匹配环境的导入、审批、文件与权限验收。记录真实通过项和缺口。

当前文档尚不能替代实际示例。首个插件落地时，应同时补充可独立构建的业务源码、包元数据、插件详细说明和上述验证证据；不要创建只有声明的空示例来表示已支持。
