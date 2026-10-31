# 桌面伴随插件的独立构建

桌面伴随插件与 MCP Apps 是两种独立协议。现有 MCP Apps 的注册、浏览器规范检查和打包流程继续运行；桌面伴随插件通过已安装的公开 `@app-plugin/build` 工具构建，不进入 MCP App 的 `ui/shared-header` 规范检查。

作者接入、SDK 入口、清单与生命周期见[App 插件与 SDK 开发](app-plugin-development.md)。本仓库目前尚无实际开发示例；下述合成测试只验证构建适配。

本仓库尚未迁入任何桌面伴随插件。脚本按 `plugins/extensions/<name>/` 中同时存在的 `package.json.app` 与 `app.plugin.json` 发现它们，清单 ID 必须匹配目录名称。只提供其中一份声明、清单损坏或同时声明 `mcpApp` 会直接失败。普通扩展和其他插件分类不进入此流程。

引入这类插件时，在准备阶段显式安装兼容的 `@app-plugin/build`、`@app-plugin/sdk`、插件声明的依赖及对应的公开 OpenClaw SDK；依赖与根锁文件一起审核。没有桌面伴随插件时，不要求安装新工具。脚本不会自动下载工具、SDK 或运行时，不从其他仓库、宿主源码或固定目录回退加载实现。

从仓库根目录运行原有命令：

```sh
npm run check
npm run build
npm run build -- example
npm run pack:apps
```

`check` 在 MCP App TypeScript 项目的根输入中排除桌面伴随插件目录，再逐包调用公开类型检查器，分别检查 Native、Main、Browser 和可选的纯展示入口。`OPENCLAW_SDK_ROOT` 显式指定与插件兼容的公开声明；构建成功不证明目标运行时具有插件所需的执行能力、权限或可信安装身份。

`build` 分别调用两类工具，支持按发现的目录名称单独构建。桌面伴随产物位于根目录 `dist/desktop-companions/`：内容身份目录及 `packages/<id>/<hash>/` 均保留公开工具的原始结构，`receipts/` 记录源码指纹和完整交付文件哈希。源码指纹覆盖插件包内的文件和根包元数据，排除依赖目录、构建目录及测试报告。原生入口保持为工具生成的 `index.js`，不能改名或只复制界面目录。

`pack:apps` 继续先执行现有 MCP App 规范检查。桌面伴随分支随后校验最新构建回执、源码指纹、完整包文件、App 内容身份以及原生绑定，再将完整 `packages/<id>/<hash>/` 复制到 `dist/plugins/extensions/<name>/`。许可、技能、原生清单、Native 与 `app/` 一起交付；压缩包仍位于 `dist/archives/extensions/`，并加入 `SHA256SUMS`。改动源码或产物后必须重新构建，不能复用旧回执。

`node --test tests/desktop-companions.test.mjs tests/app-registration.test.mjs` 使用合成包验证通用发现、两类协议隔离、公开工具加载、四面检查委托、完整复制以及陈旧或篡改产物拒绝。合成工具不验证真实插件业务，也不代替实际公开 SDK 构建、离线安装、宿主能力和运行中的启停验收。桌面插件自身的业务测试应由其声明的独立测试配置运行；现有 MCP App 浏览器测试不证明桌面伴随界面可用。

包内哈希用于完整性核对，不证明发布者身份。分发与目标运行时准入仍须遵守对应插件的公开协议、权限、可信来源和离线交付要求。
