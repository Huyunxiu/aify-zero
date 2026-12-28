# 子代理审批

> 中文副本。以 [`subagent-approvals.md`](./subagent-approvals.md) 为准。

一个 `Subagent` 遇到要人答的 `Tool` 决定时会停下来等。这一页讲子代理审批条
（`Subagent Approval Bar`）、子会话视图（`Subagent View`）里的同一个决定，以及让子运行
接着跑的那次写回。

## 子特性

- 决定还开着的时候，审批条停在后台活动停靠栏（`Background Dock`）上方。条头点出
  `Subagent`（或委派它的 Bot），卡片标题点出真实 `Tool`，写成 `server · tool`。这个决定的
  审批卡就画在条内：四行编号答案，没有规则建议时只有两行。场景里的决定带着建议，所以两个
  `Always allow` 都在。同一时刻只看一张卡，其余由翻页按钮点出；`Later` 把这一条折成一行。
- 选 `Always allow` 答复会在父会话（本会话，或本项目 / 本 Bot）上写一条放行规则，之后被答复
  的子 part 读作 `Approved · This session`（或 `This Project` / `This Bot`）。这个标签来自
  `part.approval.outcome.allowRuleScope`，刷新后也能读回。
- `Tool` 的入参和卡片一起显示，位置和转录里的卡片一样：`Tool` 会收到的参数。超过 2,000
  个字符的入参会以截断形式到达，并写明被截断：一条大入参不该随每个活动事件整份搬运。
- 审批条一次只显示一个决定，其余的翻页看。一个 step 可以停着很多调用，而输入框必须留在
  页面上。
- 一次答复清掉两处：审批条和子会话视图读的是同一个决定，两边都不用刷新。
- 停靠栏胶囊把「在等」写进它的无障碍名（`1 subagent, waiting for approval`）。看得见的
  文字只有数量，旁边一个三角标记在等。
- 答复写进子转录，变成一个状态为已答复的 `Tool` part，同时写一条 Session Action。这一步
  的每个审批都答完，子代理才接着跑。
- 在等的子代理不写完成通知（`Completion Notice`）。通知在运行真的结束时才来，带子代理
  的报告。
- 默认 `Edit` 下发快速通道之外的内置 `Tool` 会问人；`questionnaire` 在任何策略下都会问。
  MCP 服务器的工具不带注解且服务器不自动放行时会问。带 `destructiveHint: true` 的工具
  即使服务器开了 `autoApprove` 也会问。

## 人以什么路径到达（用户视角）

开会话之前，默认 Bot 上得挂一个 MCP 服务器：名字 `guard`，它的 `Tool` `destroy` 不带任何
注解。`e2e/fixtures/approval-mcp.mjs` 就是这个服务器。

建一个指到 `.e2e/verify/current.json` 里 `projectDir` 的项目，在项目里开会话，发
`Delegate a guarded task`。

对的样子：父会话回答 `Started AGENT-1. It will ask before it acts.`，停靠栏上方浮出审批条，
写着 `AGENT-1` 和 `guard · destroy`。卡是开着的，画出 `Allow once`、`Always allow 'guard ·
destroy' in this session`、`Always allow 'guard · destroy' in this Project`、否决输入框，以及
入参 `{ "id": "record-1" }`。这时还没有 `Subagent finished` 通知：子代理在等，没有回报。

按 `Allow once`。子代理执行 `Tool`，来一条 `Subagent finished` 通知，带
`The record is destroyed.`，审批条消失，父会话接着回答
`AGENT-1 says the record is destroyed.`。刷新之后三件事都还在：审批条不再出现、胶囊不再标
在等、通知还在。

换一场新现场否决：在最后一行输入文字后回车。审批条消失，通知照样来，子转录里
的 part 是已答复、且没有结果。空着回车就是不带说明的否决。

## 怎么驱动

审批条要用 `subagent-approval` 剧本，因为得让子代理自己挑一个会问人的 `Tool`：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent-approval
vp exec tsx docs/verify-aify-zero/scripts/scene.ts link
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

现场不种 MCP 服务器。拿 `.e2e/verify/current.json` 里的 `token` 和 `apiUrl` 给默认 Bot 挂一个：

```bash
curl -sS "$API/api/rpc/bot/update" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "json": { "botId": "default", "mcp": { "globalMode": "selected", "globalServerIds": [], "servers": [ { "id": "guard-mcp", "name": "guard", "enabled": true, "autoApprove": false, "exposure": "direct", "transport": { "type": "stdio", "command": "'"$(command -v node)"'", "args": ["'"$PWD"'/e2e/fixtures/approval-mcp.mjs"], "env": {} } } ] } } }'
```

选择器：

- 审批条：`getByRole("region", { name: "Subagent approvals" })`。它的文字里有委派方和
  `Tool`（`guard · destroy`）。
- 卡片：答案行一开始就在条里：`getByRole("button", { name: "Allow once" })` 和按名字匹配的
  `Always allow … in this session`。否决是名为 `No, tell the agent what to do` 的输入框，在
  里面回车就送出去。入参和卡片一起显示。
- 在等胶囊：`getByRole("button", { name: /waiting for approval/u })`。
- 通知：`getByRole("note", { name: "Subagent finished" })`。
- 第二个入口：点停靠栏那一行打开子会话视图，或在会话地址上加 `?subagent=<子 id>`。视图里
  的决定卡画的是同一个 `Tool` 和同一组动作。

一趟完整验收算对的样子：答复前有审批条和入参、子代理在等时没有通知、答复之后既有通知也有
父会话的回答、刷新后两者都还在。再用 `session/listSessionTurns`
读子转录：part 是 `dynamic-tool`，`toolName` 是 `guard__destroy`、`pluginId` 是
`mcp:guard`；`"state":"output-available"` 和 `"output":"destroyed record-1"` 才能证明 `Tool`
真的跑了。

同一条路写成无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent-approval.e2e.ts
```

它把流程跑两遍、两个入口各答一次。超过截断长度的入参是另一个用例，场景是
`subagent-approval-long-input`：条只画入参的开头，并写明
被截断，后面的内容不会到页面上。

`drive.ts` 没有映射这个表面，所以自动化就是上面那条用例；手工验收走上面的路。

## 坑

- 假模型在批准和拒绝时都回 `The record is destroyed.`，那句话永远不能当证据。只有 `Tool`
  part 能分辨：批准之后是 `output-available` 带结果文字；拒绝之后是 `approval-responded`、
  没有 `output` 键。
- 注解会结束等待。带 `readOnlyHint` 的 `Tool` 不问就放行。`autoApprove` 的服务器遇到
  `destructiveHint: true` 的工具仍会问。样板 `Tool` 故意不带注解；有人「顺手」给它加注解，
  这条用例就什么也证明不了。
- 剧本在决定之后还留着两条通配 `Noted.` 规则。再发一条会得到 `Noted.`，不会出现第二次审批。
  要再走一次审批，重开现场。
- 剧本只停在一个 `Tool` 调用上，证明不了「一步里两个决定」。「全答完才续跑」这条规则目前
  只有 agent 测试覆盖。
- 胶囊把在等的话写进无障碍名，看得见的只有数量加一个三角；只读文字节点的验收会漏掉
  「在等」这件事。
- `Deny` 之后子代理还活着：它继续跑、照样汇报。等一个「失败子代理」的验收读错了状态。
