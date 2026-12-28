# 子代理视图

子代理是稍后回报的子运行。这一页讲委派那一行、完成通知，以及子记录的只读视图。

## 子特性

- 子代理跑的时候，收起的步骤链下面浮出一张 `Subagent` 卡。展开步骤链，它变回一行步骤。
- 父回合可以在子代理之前收尾。
- 子代理落定时写一条待办通知。正常完成的通知是一个 note 块，标签 `Subagent finished`，
  带报告；落定抬头留在长通知里。被运行护栏拦停时，标签是 `子代理已拦停`
  （英文界面 `Subagent stopped`），带本地化护栏原因与报告；内核护栏摘要不显示。超过一行
  的通知是一枚按钮，打开弹窗读本地化正文。短通知没有按钮。
- 闲下来的父会话被唤醒，从通知回答，而不是再调一次工具。
- 子记录在 `/sessions/<id>?subagent=<子 id>`。它是父对话旁边的标签面板。它没有自己的输入框，
  但会答复属于子代理的待审请求，动作与审批条相同。标签用委派的描述（`Find the router`）；
  没有调用点名子代理时，回退成 `Subagent`。

## 人以什么路径到达（用户视角）

在一个会话里发 `Start a subagent that finds the router`。对的样子：子代理还在跑时，
父会话已经回答 `Started AGENT-1. It will report when it is done.`。子代理落定，出现
`Subagent finished` 块，带报告 `The router is in apps/server/src/router.ts.`，父会话接着
回答 `AGENT-1 says the router is in apps/server/src/router.ts.`。

子代理因预算或死循环停下时，通知改为 `子代理已拦停`（英文界面 `Subagent stopped`），显示
本地化的运行护栏原因与子报告。中文界面不显示英文内核摘要或详情。

按一下收起的步骤链下面那张 `Subagent` 卡。地址多出 `&subagent=<子 id>`，面板用委派
命名（`Find the router`）。`?subagent=<自己的 id>` 这种地址打开的是这个会话自己的记录，
面板叫 `Subagent`；无头视图用例用的就是这个形状。

## 怎么驱动

委派要用 `subagent` 剧本，因为得让模型自己决定去委派：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent
```

选择器：

- 通知块：`getByRole("note", { name: "Subagent finished" })`，报告文字就在里面。
- 浮出的卡：`[data-slot="surfaced-subagent"]`，名字是 `Subagent` 加任务描述。
- 父对话是页面上第一个 `getByRole("log")`。
- 只读视图：卡打开的那条用 `getByRole("tabpanel", { name: "Find the router" })`。它必须
  有宽度；收起来的面板里面装着文字，但什么也看不见。面板里
  `[data-slot="message-scroller-viewport"]` 必须有高度，文字里有子代理的回答。
- 父日志仍然有父消息，而且仍然排在第一个。

一趟完整验收算对的样子：一个 `Subagent finished` 块、块上没有按钮、报告文字只出现一次、
父回答排在通知之后、只读面板真的画出子记录。

同一条路写成无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent-view.e2e.ts
```

## 坑

- 子代理的回答是故意放慢的（第一块等 1.5 秒）。先查父回答的一趟可能还在这段窗口里；那是
  正确状态，不是卡住。
- 短通知块没有按钮。别在它上面找复制或重新生成；超出一行的报告在弹窗里打开。
- 被拦停的子代理使用 `子代理已拦停` / `Subagent stopped`，不是 `Subagent finished`。持久化
  的通知文本仍为父模型带内核标记，界面会隐藏它。
- 父和子问同一个假供应商、用同一个模型。它们只差系统提示里的那句
  `launched by a parent agent`；自动化用例靠请求体区分。
- `Stop` 提供的两种回答不在这场戏里。它们在 agent 的测试和
  `docs/testing/subagent-acceptance.md` 里。
