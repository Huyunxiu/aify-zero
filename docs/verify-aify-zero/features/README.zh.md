# 特性地图

> 中文副本。以 [`README.md`](./README.md) 为准。

每个用户能碰到、又可能被改动弄坏的特性一个文件。验收时只走这次改动碰到的那些文件。
索引本身要对着应用核一遍：打不开的条目是文档 bug，不是通过。

| 特性                                      | 入口                                             | 现场剧本                                                          | 自动化检查                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [会话生命周期](session-lifecycle.zh.md)   | 侧栏的 `New Session`                             | `session-delete`                                                  | `drive.ts --feature session-lifecycle`、`e2e/session-delete.e2e.ts`                                                                                        |
| [输入框与队列](composer-queue.zh.md)      | 页面底部的输入框                                 | `slow-answer`                                                     | `e2e/composer.e2e.ts`、`e2e/batching.e2e.ts`                                                                                                               |
| [审批](approvals.zh.md)                   | 输入框工具栏的档位按钮                           | `edit-then-answer`；测卡片用 `job-notice`                         | `e2e/approval-policy.e2e.ts` 只覆盖档位与文件写入；卡片、`Auto`、`Allow Rules` 暂无自动化用例                                                              |
| [扩展协议](extension-protocol.zh.md)      | workbench 的 `EveryStep`；回复的 `Step Chain`    | `docs/verify-aify-zero/scenes/extension-*.json`（辅助脚本自己起） | `docs/verify-aify-zero/scripts/extension-protocol.ts`；`packages/agent-client/tests/extension-protocol.test.ts`、`packages/ui/tests/extension-ui.test.tsx` |
| [子代理视图](subagent-view.zh.md)         | 会话地址上的 `?subagent=<id>`                    | `subagent`                                                        | `e2e/subagent-view.e2e.ts`、`e2e/subagent.e2e.ts`                                                                                                          |
| [子代理审批](subagent-approvals.zh.md)    | 后台活动停靠栏上方那条                           | `subagent-approval`                                               | `e2e/subagent-approval.e2e.ts`                                                                                                                             |
| [子代理续跑](subagent-continuation.zh.md) | 子代理跑着时留下的轮边界待办项（API）            | `subagent-continuation`                                           | `drive.ts --feature subagent-continuation`、`e2e/subagent-continuation.e2e.ts`                                                                             |
| [Bot 委派](bot-delegation.zh.md)          | Bot 行菜单的 `Configure` → `Delegation`          | 任意                                                              | `e2e/bot-delegation.e2e.ts`                                                                                                                                |
| [委派 Bot 运行](delegated-bot.zh.md)      | `Delegation` → `Selected`，然后发一条消息        | `delegated-bot`                                                   | `e2e/delegation-run.e2e.ts`                                                                                                                                |
| [快捷键](shortcuts.zh.md)                 | `Settings` → `Shortcuts`，或侧栏徽章             | 任意                                                              | `vp run e2e --grep "Shortcuts start a Session\|A cleared Shortcut frees"`                                                                                  |
| [供应商与设置](providers-settings.zh.md)  | 左下角的 `Settings`                              | 任意                                                              | `e2e/provider-settings.e2e.ts`、`e2e/bots-settings.e2e.ts`、`e2e/settings-keepalive.e2e.ts`                                                                |
| [分叉](fork.zh.md)                        | 回答动作行里的分叉图标                           | 手工                                                              | `packages/ui/tests/assistant-message-fork.test.tsx`、`packages/server/tests/session-fork-composition.test.ts`（子代理那一支）                              |
| [侧边会话](side-session.zh.md)            | 输入框里的 `/btw`、面板标签或 `?side=`           | `docs/verify-aify-zero/scenes/side-session.json`                  | `drive.ts --feature side-session`、`e2e/side-session.e2e.ts`                                                                                               |
| [自动化任务](automations.zh.md)           | `New Session` 下面的「自动化」                   | `docs/verify-aify-zero/scenes/automations.json`                   | `drive.ts --feature automations`、`e2e/automation.e2e.ts`                                                                                                  |
| [产物](artifacts.zh.md)                   | 会话面板的 `Files` → `Artifacts`                 | `artifact-workbench`；`artifact-v2-html`                          | `e2e/artifact-workbench.e2e.ts`                                                                                                                            |
| [记忆](memory.zh.md)                      | 设置、项目菜单、Bot 设置或上下文窗口中的「记忆」 | `docs/verify-aify-zero/scenes/memory.json`                        | `docs/verify-aify-zero/scripts/memory.ts`                                                                                                                  |

## 让地图保持诚实

- 人能看到新表面时加一个文件。新路由、新面板、输入框上的新控件都算。新加一个辅助函数
  不算。
- 表面没了就删掉文件。不要「先留着」。
- 写清特性需要的剧本。一个现场从头到尾只有一个假供应商剧本，所以换剧本就要换现场。
- 有自动化检查就点名。只有手工路径、没有用例的地方，正是这份指南存在的理由；照实写，
  不要暗示有覆盖。
