# 特性地图

> 中文副本。以 [`README.md`](./README.md) 为准。

每个用户能碰到、又可能被改动弄坏的特性一个文件。验收时只走这次改动碰到的那些文件。
索引本身要对着应用核一遍：打不开的条目是文档 bug，不是通过。

| 特性                                      | 入口                                               | 现场剧本                                                                                                        | 自动化检查                                                                                                                                                                                                                          |
| ----------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [会话生命周期](session-lifecycle.zh.md)   | 侧栏的 `New Session`                               | `session-delete`                                                                                                | `drive.ts --feature session-lifecycle`、`e2e/session-delete.e2e.ts`                                                                                                                                                                 |
| [输入框与队列](composer-queue.zh.md)      | 页面底部的输入框                                   | `slow-answer`                                                                                                   | `e2e/composer.e2e.ts`、`e2e/batching.e2e.ts`                                                                                                                                                                                        |
| [审批](approvals.zh.md)                   | 输入框工具栏的档位按钮                             | `edit-then-answer`；后台任务用 `job-notice`                                                                     | `e2e/approval-policy.e2e.ts` 覆盖 Edit、Read-only、文件写入与无人值守的定时器运行；`e2e/subagent-approval.e2e.ts` 走 `Allow once` 并显示子代理审批栏的拒绝输入框；拒绝提交、会话卡片的规则/拒绝操作、`Auto`、`Allow Rules` 仍无用例 |
| [扩展协议](extension-protocol.zh.md)      | workbench 的 `EveryStep`；回复的 `Step Chain`      | `docs/verify-aify-zero/scenes/extension-*.json`（辅助脚本自己起）                                               | `docs/verify-aify-zero/scripts/extension-protocol.ts`、`docs/verify-aify-zero/scripts/storybook-check.ts`；`packages/agent-client/tests/extension-protocol.test.ts`、`packages/ui/tests/extension-ui.test.tsx`                      |
| [子代理视图](subagent-view.zh.md)         | 会话地址上的 `?subagent=<id>`                      | `subagent`                                                                                                      | `e2e/subagent-view.e2e.ts`、`e2e/subagent.e2e.ts`                                                                                                                                                                                   |
| [子代理审批](subagent-approvals.zh.md)    | 后台活动停靠栏上方那条                             | `subagent-approval`                                                                                             | `e2e/subagent-approval.e2e.ts`                                                                                                                                                                                                      |
| [子代理续跑](subagent-continuation.zh.md) | 子代理跑着时留下的轮边界待办项（API）              | `subagent-continuation`                                                                                         | `drive.ts --feature subagent-continuation`、`e2e/subagent-continuation.e2e.ts`                                                                                                                                                      |
| [Bot 委派](bot-delegation.zh.md)          | Bot 行菜单的 `Configure` → `Delegation`            | 任意                                                                                                            | `e2e/bot-delegation.e2e.ts`                                                                                                                                                                                                         |
| [委派 Bot 运行](delegated-bot.zh.md)      | `Delegation` → `Selected`，然后发一条消息          | `delegated-bot`                                                                                                 | `e2e/delegation-run.e2e.ts`                                                                                                                                                                                                         |
| [快捷键](shortcuts.zh.md)                 | `Settings` → `Shortcuts`，或按侧栏徽章上显示的按键 | 任意                                                                                                            | `e2e/shortcuts.e2e.ts`、`e2e/shortcuts-availability.e2e.ts`、`e2e/shortcuts-desktop.e2e.ts`                                                                                                                                         |
| [供应商与设置](providers-settings.zh.md)  | 左下角的 `Settings`                                | 任意                                                                                                            | `e2e/provider-settings.e2e.ts`、`e2e/bots-settings.e2e.ts`、`e2e/settings-keepalive.e2e.ts`、`e2e/settings-focus.e2e.ts`                                                                                                            |
| [分叉](fork.zh.md)                        | 回答动作行里的分叉图标                             | `artifacts-and-deliverables`（成功路径）；失败路径手工                                                          | `e2e/artifacts-and-deliverables.e2e.ts`；`packages/ui/tests/assistant-message-fork.test.tsx`、`packages/server/tests/session-fork-composition.test.ts`（子代理那一支）                                                              |
| [侧边会话](side-session.zh.md)            | 输入框里的 `/btw`、面板标签或 `?side=`             | `docs/verify-aify-zero/scenes/side-session.json`                                                                | `drive.ts --feature side-session`、`e2e/side-session.e2e.ts`                                                                                                                                                                        |
| [自动化任务](automations.zh.md)           | `New Session` 下面的「自动化」                     | `docs/verify-aify-zero/scenes/automations.json`                                                                 | `drive.ts --feature automations`、`e2e/automation.e2e.ts`                                                                                                                                                                           |
| [产出文件与产物](artifacts.zh.md)         | 会话面板的 `Files` → `Outputs` 或 `Artifacts`      | `artifacts-and-deliverables`；`artifact-workbench`；`artifact-v2-html`；第二轮用例各自起现场                    | `e2e/artifacts-and-deliverables.e2e.ts`；`e2e/artifacts-wave2.e2e.ts`                                                                                                                                                               |
| [记忆](memory.zh.md)                      | 设置、项目菜单、Bot 设置或上下文窗口中的「记忆」   | `docs/verify-aify-zero/scenes/memory.json`                                                                      | `docs/verify-aify-zero/scripts/memory.ts`                                                                                                                                                                                           |
| [运行护栏](run-guard.zh.md)               | 设置里的预算、被拦停的会话或被拦停的子代理通知     | 新现场：`edit-then-answer`、`run-guard-main-budget`、`run-guard-subagent`、`run-guard-loop`（辅助脚本自己启动） | `docs/verify-aify-zero/scripts/run-guard.ts`、`e2e/run-guard.e2e.ts`                                                                                                                                                                |
| [发件箱](outbox.zh.md)                    | 桌面通知与会话的已读标记                           | `outbox`；`outbox-deliveries`；`unauthorized`（错误）；`slow-answer`（隐藏页面）                                | `e2e/outbox.e2e.ts`、`e2e/outbox-hidden.e2e.ts`、`e2e/run-guard.e2e.ts`                                                                                                                                                             |
| [透明效果](transparency.zh.md)            | `Settings` → `Appearance` → `Transparency`         | `slow-answer`；任意现场                                                                                         | `e2e/transparency.e2e.ts`；macOS Electron 原生材质实机检查                                                                                                                                                                          |

| [插件 local-link](plugin-local-link.zh.md) | `能力` → `插件` → `本地链接`（背后是 API `plugin/linkLocal`） | `docs/verify-aify-zero/scenes/plugin-local-link.json`；浏览器用例用 `slow-answer` | `docs/verify-aify-zero/scripts/plugin-local-link.ts`；`docs/verify-aify-zero/scripts/drive-plugins.ts`；`e2e/plugin-capabilities.e2e.ts`；`vp run verify:server-package`（打包服务器 host version） |
| [能力中心插件](capabilities-plugins.zh.md) | 侧栏 `能力` → `插件`、`Skills`、`MCP 服务器` | `slow-answer`（E2E）；`docs/verify-aify-zero/scenes/plugin-local-link.json`（RPC 账本） | `e2e/plugin-capabilities.e2e.ts`；`docs/verify-aify-zero/scripts/drive-plugins.ts` |
| [外部打开](external-open.zh.md) | 文件视图与改动视图标题栏拆分按钮、文件树右键菜单；产出工具栏 | `edit-then-answer`；`artifacts-and-deliverables` | `e2e/external-open.e2e.ts`；`docs/verify-aify-zero/scripts/desktop-scene.ts --smoke` |

## 只有自动化覆盖的表面

这些表面已有端到端用例，但还没有手工特性文件。用例在这里也登记，改动用例时仍有验收起点。
需要手工步骤时再补特性文件。

| 表面                               | 用例                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------ |
| Bot 删除（设置页、侧栏、隐藏会话） | `e2e/bot-delete.e2e.ts`                                                  |
| Bot 头像                           | `e2e/bots-avatar.e2e.ts`                                                 |
| 会话面板上下文拆分                 | `e2e/context-breakdown.e2e.ts`                                           |
| 后台任务完成通知                   | `e2e/job-notice.e2e.ts`                                                  |
| 主流程（项目、会话、消息、改动）   | `e2e/journey.e2e.ts`                                                     |
| 编辑框模型选择器                   | `e2e/model-select.e2e.ts`                                                |
| 插件画布与插件页面                 | `e2e/plugin-canvas.e2e.ts`、`e2e/plugin-canvas-session.e2e.ts`           |
| 供应商模型与预设                   | `e2e/provider-models.e2e.ts`、`e2e/provider-presets.e2e.ts`              |
| Background Dock 运行进度条         | `e2e/run-progress.e2e.ts`                                                |
| 会话顺序                           | `e2e/session-order.e2e.ts`                                               |
| 会话面板折叠与布局                 | `e2e/session-panel-collapse.e2e.ts`                                      |
| 会话重连                           | `e2e/session-reconnect.e2e.ts`                                           |
| 侧栏折叠                           | `e2e/sidebar-collapse.e2e.ts`                                            |
| 登录入口（拒绝已存令牌、兑换票据） | `e2e/sign-in-gate.e2e.ts`                                                |
| Storybook 桌面更新与过滤栏         | `e2e/storybook-desktop-update.e2e.ts`、`e2e/storybook-filter-bar.e2e.ts` |
| 带 `play` 函数的 Storybook 故事    | `e2e/storybook-play-stories.e2e.ts`                                      |
| 定时器与收件箱                     | `e2e/timer.e2e.ts`                                                       |
| 会话面板的 Trace View              | `e2e/trace-view.e2e.ts`                                                  |

## 让地图保持诚实

- 人能看到新表面时加一个文件。新路由、新面板、输入框上的新控件都算。新加一个辅助函数
  不算。
- 表面没了就删掉文件。不要「先留着」。
- 写清特性需要的剧本。一个现场从头到尾只有一个假供应商剧本，所以换剧本就要换现场。
- 有自动化检查就点名。只有手工路径、没有用例的地方，正是这份指南存在的理由；照实写，
  不要暗示有覆盖。
