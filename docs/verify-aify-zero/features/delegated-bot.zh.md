# 委派 Bot 运行

父会话把一个自定义 Bot 启成子代理。这一页讲运行与那些点名它的界面；授权它的设置另有页面。

## 子特性

- 父 Assistant 用 `bot_id` 调 `create-subagent`，子会话用目标 Bot 的指令、模型与工具组跑。
- 子会话的 `bot_id` 等于父会话的 Bot，`delegate_bot_id` 是目标 Bot，所以子会话留在父 Bot
  的树里。
- 父会话的界面点名目标 Bot：浮出的卡片、背景停靠行、活动视图行、Subagent 视图标签，以及
  完成通知（`delegated Bot <name>`）。被运行护栏拦停时，通知改为 `子代理已拦停`
  （英文界面 `Subagent stopped`），显示本地化护栏原因与报告，中断通知不点出
  `delegated Bot` 角色。
- 子会话永远不进侧栏：会话列表只含 `kind = "main"`。
- 子会话不能再委派、不能弹问卷、不给自己取标题。审批策略取父会话与目标 Bot 中更严的那个，
  沙箱不弱于父会话。`ask` 会透传出来，由人来答复；子会话不会替自己回答。

## 人以什么路径到达（用户视角）

先给一个 Bot 指定可委派对象（`Delegation` → `Selected`，或 `All`），然后在第一个 Bot 的
会话里发 `Ask the reviewer which file holds the answer`。

对的样子：收起的步骤链下面浮出一张以目标 Bot 命名的卡片，父会话回答
`Reviewer answered in notes.md.`，停靠显示 `1 subagent`，`Subagent finished` 块里写着
`delegated Bot Reviewer`。侧栏仍只列出父会话，点卡片能读到子会话的回答。

目标 Bot 因运行护栏预算或死循环停下时，通知改为 `子代理已拦停`，显示本地化护栏原因与
子报告，不再显示 `delegated Bot` 角色；卡片与停靠仍然点名目标 Bot。

## 用场景驱动

这个运行需要 `delegated-bot`：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario delegated-bot
```

场景文件把目标 Bot 写成 `TARGET_BOT_ID`。无头用例在第一个请求之前改写内存中的规则；已经
启动的场景会保留它自己的规则副本。手动验收时，复制场景 JSON，把 `TARGET_BOT_ID` 换成真实
Bot id，再用该文件启动 `scene.ts`：`--scenario <你的文件>.json`。

选择器：

- 浮出卡片：`[data-slot="surfaced-subagent"]`，里面有目标 Bot 的名字，无障碍名里也有。
- 停靠：`getByRole("button", { name: "1 subagent" })`；它的弹层内容
  （`[data-slot="popover-content"]`）里有以该 Bot 命名的那一行。
- 活动视图：先 `getByRole("button", { name: "Open in panel" })`，再
  `getByRole("tabpanel", { name: "Activity" })`。
- Subagent 视图：点卡片，然后找名字里带该 Bot 的标签。
- 通知：`getByRole("note", { name: "Subagent finished" })`，文字含 `delegated Bot <name>`。
- 侧栏事实：`session/listSessions` 只返回主会话，而停靠已经数到一个子代理。

完整通过的样子：卡片、停靠行、活动行、Subagent 标签与通知都点名该 Bot，会话列表里没有子会话。

同一条路径的无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/delegation-run.e2e.ts
```

机器忙的时候一次只跑一个场景（`--workers=1`）；两个场景并行会让慢子代理看起来像卡住。

## 坑

- `### Delegatable Bots` 目录段只在 Bot 有授权对象时出现。`None` 时 `create-subagent` 没有
  `bot_id` 可给，跑的是内置子代理而不是委派 Bot。
- 父会话的第一句回答可能在子代理还在跑时出现。这是按回合往复的要点，不是卡住。
- 把 `describeSubagentRole` 里的委派角色删掉，只有通知那条断言变红：卡片与停靠各自从自己的
  字段读 Bot。怀疑点名的断言是空转时，就用这个变异当探针。
- 被运行护栏拦停的子代理使用 `子代理已拦停`（英文界面 `Subagent stopped`）。该中断通知的
  可见正文是本地化护栏摘要，所以没有角色名称。
