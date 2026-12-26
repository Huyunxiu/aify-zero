# 插件 local-link

> 中文副本。以 [`plugin-local-link.md`](./plugin-local-link.md) 为准。

`local-link` 把一个本地目录接成插件或独立技能。安装记录保存绝对目录路径，宿主监听
它的清单、技能、MCP 与 hook 文件。清单损坏时保留安装记录与 `${PLUGIN_DATA}`，文件修好
后自动恢复。

## 子特性

- `plugin/linkLocal` 接受带 `aify-plugin.json`、`agent-plugins.org` `plugin.json`，或根
  目录只有 `SKILL.md` 的目录。
- 已连接的插件在 `plugin/get` 与 `plugin/list` 中列出技能与现役 MCP 服务器。
- 监听器在下一轮 Run 应用技能修改。MCP 修改经 `McpHost` 对账。
- `plugin/reload` 与 `plugin/reloadAll` 不依赖文件修改即可重载。
- 损坏的记录保留账本行与 `${PLUGIN_DATA}`，清单修好回到 `active`。
- 逃逸软链接与 `..` 引用会被拒绝。

## 用户怎么走到这里

打开侧栏的 `能力`，停在 `插件` 分组，选择 `本地链接`，填入绝对目录路径并点击
`添加链接`。新插件会在右侧 Drawer 中打开并显示 `Local / Dev` 徽标；改盘后用 `立即重载`
（Reload now）重载，用开关启用或停用。需要信任审查的项目会在插件列表上方显示 Workspace
Trust 横幅。

`plugin/*` RPC 路由仍是该页面背后的接口。验收辅助脚本同时走浏览器路径
（`docs/verify-aify-zero/scripts/drive-plugins.ts`）与账本路径
（`docs/verify-aify-zero/scripts/plugin-local-link.ts`）。

## 用指南辅助脚本走一遍

```bash
vp exec tsx docs/verify-aify-zero/scripts/plugin-local-link.ts
```

辅助脚本用 `docs/verify-aify-zero/scenes/plugin-local-link.json` 起自己的现场，并把证据
写到 `.e2e/verify/evidence/<stamp>-plugin-local-link/`。

它创建原生插件目录、`agent-plugins.org` 目录、单文件 `SKILL.md` 目录，以及一个带逃逸
`SKILL.md` 软链接的目录。它通过公开 RPC 连接三个合法目录，并断言账本有三条
`local-link` 行、`local_path` 是绝对路径、没有托管副本目录、每行都有一个真实的
`plugin-data/<installId>` 目录。恶意目录必须返回 `PLUGIN_PATH_CONTAINMENT_VIOLATION`，
账本保持不变。

辅助脚本随后通过假供应商运行对话。第一轮 Run 必须列出三个技能并加载 alpha 正文。它
修改 alpha 的 `SKILL.md`；同会话的下一轮 Run 必须显示新描述，新会话必须加载新正文。
它向 `${PLUGIN_DATA}` 写入哨兵文件，破坏原生清单，并断言记录状态是 `broken`、三条
账本行都还在、哨兵文件也还在。恢复清单后，记录必须变成 `active`，新一轮 Run 必须
再次加载 alpha 正文。

打包服务器的 host version 冒烟是独立命令。先运行 `vp run @workspace/server-app#build`，
再运行 `vp run verify:server-package`。

## 注意

- `load-skill` 工具的入参是 `skill`，不是 `name`。
- 会话会记住已经加载的技能。要证明修改后的技能正文，请用新会话。
- 假供应商需要为每个会话标题单独准备非流式规则。
- 轮询 `plugin/get` 判断监听结果，不要依赖固定睡眠。
