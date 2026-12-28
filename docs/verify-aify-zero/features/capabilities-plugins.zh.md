# 能力中心插件

能力中心（Capabilities Page）是会话可获得的全部能力的入口：插件（含技能、MCP 服务器、
Hook 与配置）、独立技能、MCP 服务器。每一行都标明来源（Capability Origin）：内置、宿主、
注册源或插件。

## 子功能

- 侧栏 `能力` 打开 `插件` 分组；顶部分段控件在 `插件`、`Skills`、`MCP 服务器` 间切换。
- `插件`：来源筛选（全部 / 内置 / 插件 / 注册源）、搜索与全局 `Plugin Hooks` 开关。local-link 插件
  显示 `Local / Dev` 徽标与 `立即重载`。
- `Store`（浏览商店）：静态 JSON 目录、MCP 注册源、技能源或 Git/本地路径。添加源后浏览条目；
  `Install` 打开统一安装确认（依赖 DAG、守卫 Hook 与必填配置键）。
- 右侧 Drawer 三页签：`配置与密钥`（扁平配置 + 掩码加密的 Managed Secret，明文不回显）、
  `组件贡献`（`onError: "deny"` 失败拦截守卫二次确认后才可关闭）、`诊断与回滚`（实时生效链
  诊断、升级安全 Diff、双槽位离线回滚）。
- `Skills` 与 `MCP 服务器` 统一列出宿主、注册源与插件贡献；插件来源的技能跳回其 Drawer；
  托管 MCP 的直接暴露开关由 `UserSettings.directExposureMcpIds` 支撑。
- Workspace Trust：声明项目插件的项目显示审查横幅，对话框高亮 URL 覆写；修改仓库内插件或
  清单会让指纹变为 `stale-fingerprint`，横幅重新出现。
- Bot 设置的 `Plugins` 分组（`/bots/$botId/settings/plugins`）管理该 Bot 的插件分配；项目
  对话框列出项目本地插件绑定。

## 用户怎么走到这里

打开侧栏 `能力`。`插件` 是默认分组；用分段控件切到 `Skills` 或 `MCP 服务器`。在 `插件`
里用 `本地链接` 接入已有目录，用 `Store` 接入注册源，点击插件行打开 Drawer。

## 用指南辅助脚本驱动

```bash
vp exec tsx docs/verify-aify-zero/scripts/drive-plugins.ts
```

驱动用自己的 `slow-answer` 现场启动隔离栈，把每个状态的截图与最终 `results.json` 写到
`.e2e/verify/evidence/<stamp>-plugin-capabilities/`，并通过接口核对持久化副作用。非零退出
会指出第一个失败状态。随仓库的浏览器用例 `e2e/plugin-capabilities.e2e.ts` 覆盖同一段
Slice 7 旅程，Capabilities UI 改动时在 CI 运行。

## 注意

- 会话在能力中心背后保持挂载；输入框仍在 DOM 中。
- `onError: "deny"` 守卫保持失败拦截，直到显式确认或全局 `Plugin Hooks` 开关暂停全部 Hook。
- 进入统一安装确认时 `Store` 会关闭；两个模态对话框不应同时打开。
