# 子代理视图

子代理是稍后回报的子运行。这一页讲委派那一行、完成通知，以及子记录的只读视图。

## 子特性

- 子代理跑的时候，父对话里出现一行委派。
- 父回合可以在子代理之前收尾。
- 子代理落定时写一条待办通知。通知是一个 note 块，标签 `Subagent finished`，带名字和
  报告。它没有按钮。
- 闲下来的父会话被唤醒，从通知回答，而不是再调一次工具。
- 子记录的只读视图在 `/sessions/<id>?subagent=<id>`。它是父对话旁边的 `Subagent`
  面板，只读。

## 人以什么路径到达（用户视角）

在一个会话里发 `Start a subagent that finds the router`。对的样子：子代理还在跑时，
父会话已经回答 `Started AGENT-1. It will report when it is done.`。子代理落定，出现
`Subagent finished` 块，带报告 `The router is in apps/server/src/router.ts.`，父会话接着
回答 `AGENT-1 says the router is in apps/server/src/router.ts.`。

只读视图就是一个地址：拿会话地址，加上 `?subagent=<sessionId>`。

## 怎么驱动

委派要用 `subagent` 剧本，因为得让模型自己决定去委派：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent
```

选择器：

- 通知块：`getByText("Subagent finished")`，以及它下面的报告文字。
- 父对话是页面上第一个 `getByRole("log")`。
- 只读视图：`getByRole("tabpanel", { name: "Subagent" })`。它必须有宽度；收起来的面板
  里面装着文字，但什么也看不见。面板里 `[data-slot="message-scroller-viewport"]` 必须有
  高度，文字里有子代理的回答。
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
- 通知块没有按钮。别在它上面找复制或重新生成。
- 父和子问同一个假供应商、用同一个模型。它们只差系统提示里的那句
  `launched by a parent agent`；自动化用例靠请求体区分。
- `Stop` 提供的两种回答不在这场戏里。它们在 agent 的测试和
  `docs/testing/subagent-acceptance.md` 里。
