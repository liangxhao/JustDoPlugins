# 插件分类与列表

插件按独立安装与交付单元分为四类，源码和详细文档使用相同的类型与名称。

| 类型 | 范围 | 源码（相对仓库根目录） | 当前实现 |
| ---- | ---- | ---------------------- | -------- |
| [extensions](extensions/README.md) | OpenClaw 原生扩展，可附带 MCP 服务、MCP App、Skill 或 Hook | `plugins/extensions/<name>/` | Univer、Perspective、Knowledge Wiki |
| [skills](skills/README.md) | 独立分发的技能说明及配套资源 | `plugins/skills/<name>/` | 暂无 |
| [mcp-servers](mcp-servers/README.md) | 独立配置与运行的 MCP 服务 | `plugins/mcp-servers/<name>/` | 暂无 |
| [hooks](hooks/README.md) | 独立分发的事件钩子 | `plugins/hooks/<name>/` | 暂无 |

当前插件通过原生扩展安装，因此归入 extensions；它们内含的 MCP 服务和 MCP App 仍属于各自扩展，不另算独立 MCP 服务。
扩展附带的任务 Skill 同样随所属扩展交付，不列为独立 skills 插件。

未实现方向的状态、取舍与来源统一见[后续计划与调研](../plans/README.md)。新增方向以可嵌入的轻量 MCP App 为主，按独立交付单元选择类型；候选完成实际开发与相应验收后再加入本列表。

每类列表由 `docs/plugins/<type>/README.md` 维护，各插件详细说明统一位于 `docs/plugins/<type>/<name>/README.md`。新增插件时同步更新对应类型列表与[文档导航](../README.md)。

交付产物按类型输出到 `dist/plugins/<type>/<name>/` 和 `dist/archives/<type>/`。当前构建与打包支持 extensions 中注册的 MCP App，以及[桌面伴随插件独立分支](../development/desktop-companion-builds.md)；当前实际插件均为 MCP App，App 规范测试仅适用于该协议。其余类型尚未提供专用构建与打包流程。
