# 扩展协议

> 中文副本。以 [`extension-protocol.md`](./extension-protocol.md) 为准。

插件通过 Agent 协议画自己的内容。浏览器与服务端用同一批事件重建，所以流式中的回复与刷新后的
同一条回复读起来一致。插件标记为静默的 part 只进记录，没有注册视图时不画。

## 子特性

- 可见的扩展 part 在没有为它的 `(pluginId, kind)` 注册视图时画降级卡片：卡片显示
  `fallback.title`、`fallback.text` 和插件 id。它不画原始 JSON，也不报错。
- 静默扩展 part 在它的 `(pluginId, kind)` 没有注册视图时什么都不画；有注册视图时仍然画。
  只有被隐藏静默 part 的回复完全不画 `Step Chain` 头：步骤链只数人看得见的 part。
- 静默 part 仍然进记录：回合里有 1 个 `extension` 步骤，`pluginId: "builtin.title"`、
  `kind: "session-title"`，外加 1 个 `visibility: "silent"`、`state: "done"`、带
  `data.title` 的 part。
- 内置起名扩展是第一个真实生产者。它的 `extension.part.end` 帧让标题在页头与侧栏更新，不需要
  刷新页面。
- 已批准的审批在记录里回显放行范围：`en-US` 下是 `Approved · This session`，`zh-CN` 下是
  `已批准 · 当前会话`。范围存成 `part.approval.outcome.allowRuleScope`，刷新后也能读回。
- 在协议层失败的运行时工具（MCP 工具）画成失败行：行上带 `data-status="failed"`，记录里是
  `dynamic-tool`、`state: "output-available"`、`output.code: "error"`。输出文本点名服务器与
  工具。
- 标题请求在回合运行中失败时，撤回自己的 part 且不留半成品：日志里没有 `extension` 步骤，记录
  里也没有，标题保持 `Untitled`。
- 扩展帧走会话流（`extension.part.upsert`、`extension.part.end`、
  `extension.part.retract`），绝不进会话事件日志。日志改用 `step.settle` 保存定稿的步骤。
- 瞬态 `{ "type": "extension" }` 信号只发给在线订阅者，从不落盘。挂载的插件钩子扩展在插件
  钩子触发时产生它们。

## 人以什么路径到达（用户视角）

workbench 不需要网络就能看到卡片：`vp run storybook`，然后
`Blocks/AssistantMessage → EveryStep`。这个 story 每个步骤视图画一行，所以降级卡片、失败行、
动态工具行都在同一屏。

运行中的应用通过一条回复到达同一批组件。静默的起名 part 没有自己的行，所以它的证据是记录加上
页头里的标题。已批准的审批在工具自己的正文里：先展开 `Step Chain`，再点工具行
（`guard · destroy`）。

审批需要一个会问的工具。辅助脚本装一个 MCP 服务器，它的工具不带标注、也不自动放行，让审批
路径落在一个有注册视图的工具上。

## 怎么驱动

每个用例需要自己的假供应商剧本，而一个录好的现场终身只服务一个剧本。所以辅助脚本为每个用例
各起一套现场，不依赖 `scene.ts` 记录的状态。

```bash
vp exec tsx docs/verify-aify-zero/scripts/extension-protocol.ts
```

只跑一个用例，做一次短验收：

```bash
vp exec tsx docs/verify-aify-zero/scripts/extension-protocol.ts --case plain
```

用例是 `plain`、`approval`、`failed-tool`、`title-failure` 和 `wire`。

- `plain`（`scenes/extension-plain-title.json`）：一条纯文本回复。页面不画 `Step Chain` 头、
  不画步骤行；标题要在页面标记存活期间从 `Untitled` 变成 `Plain reply title`；记录里要有静默
  步骤与 part；日志里要有 1 条定稿的扩展步骤，且没有 `session.title.*` 事件、没有
  `extension.part.*` 帧。
- `approval`（`scenes/extension-approval-scope.json`，加 `e2e/fixtures/approval-mcp.mjs`）：
  点 `Always allow 'guard · destroy' in this session`。工具正文要显示
  `Approved · This session`；把语言切到 `zh-CN` 并刷新后，同一正文要显示
  `已批准 · 当前会话`；记录里要有 `outcome.allowRuleScope: "session"`。
- `failed-tool`（`scenes/extension-failed-dynamic-tool.json`，加 `fixtures/failing-mcp.mjs`）：
  一个回合调用同一服务器的两个工具。`destroy` 回 JSON-RPC 错误，`echo` 回结果，所以同一个
  part 类型必须在页面上画出**一行 `failed`、一行 `complete`**。两行同态就是这条用例要抓的
  失败；记录里两个 part 分别要留 `output.code: "error"` 与 `"ok"`。
- `title-failure`（`scenes/extension-title-failure.json`）：标题请求回 `400`，回复同时流式
  三秒。回合要完成，页面不画链与行，标题保持 `Untitled`，日志里没有定稿的扩展步骤。两条
  「不存在」断言只有在请求真的失败时才有意义，所以辅助脚本把 API 里记录失败的那行
  （`failed to generate session title … 400`）复制成 `api.log` 并断言它在。
- `wire`（`scenes/extension-plain-title.json`）：一个真实 oRPC 订阅者为还没有行的会话打开
  `streamSessionEvents`，随后会话才开始。订阅者要收到 `step.start`（
  `stepType: "extension"`、`pluginId: "builtin.title"`）、`extension.part.upsert`、
  `extension.part.end` 和 `run.end`；日志里要留定稿步骤、没有扩展帧。瞬态帧检查按流上实际
  收到的计数判断：0 帧记 `BLOCKED`（这个纯文本现场不触发插件钩子），出现帧记 `FAIL`，直到
  这条检查学会同时证明送达与零落盘。

workbench 有自己的辅助脚本，先让 workbench 跑在 6006 端口：

```bash
vp exec tsx docs/verify-aify-zero/scripts/storybook-check.ts \
  --base http://localhost:6006
```

它检查 fixture 真的持有的东西：降级卡片（`PR Review`、`1 finding in auth.ts`、展开后正文里的
`acme.pr-review`）；同一条链里一行 `failed` 挨着一行 `complete`（`Grep` 对 `Read packages`）；
链头能开能关；工具栏切换调色板时页面背景必须跟着变。画成原始 JSON 或崩掉，就是这次验收要
抓的失败。

它不声称「静默 part 不绘制」：fixture 里没有静默 part。那条事实由 `extension-protocol.ts`
在运行的应用里证明。

## 证据

辅助脚本在 `.e2e/verify/evidence/<stamp>/extension-protocol/` 下每个用例写一个目录：

- 每个命名状态一张截图（`01-plain-reply.png`、`01-approved-session-scope.png`、
  `02-approved-scope-zh.png`、`01-failed-dynamic-tool.png`、`01-title-failure.png`）；
- 证明落盘事实的用例写 `events.jsonl`；
- `title-failure` 的触发写 `api.log`；
- `wire` 用例写 `frames.json`；
- 审批与失败工具用例写 `turn-content.json`；
- `summary.json` 列出每条检查与状态；
- workbench 的结果在旁边的 `storybook/` 目录，文件是 `storybook-check.json`。

每条证据都要能失败：

- 画出了静默 part、纯文本回复出现 `Step Chain` 头、或链计数大于 0；
- 页面标记存活时标题仍是 `Untitled`（流帧丢了），或标题只在刷新后才出现；
- 审批行没有范围，或范围只在 `en-US` 下存在；
- 同类型的两个 MCP 调用画成同一种行，或记录里没有那两种 code；
- 标题失败后仍有定稿的扩展步骤，或记录里留着 `streaming` 的 part；
- `events.jsonl` 里出现扩展帧，或流上没有 `extension.part.end`。

## 坑

- 静默 part 在没有注册视图时什么都不画。没有卡片不是 bug，记录才是证据。
- 审批范围只在工具正文里出现。先展开步骤链；行还收着时什么都不显示。
- 辅助脚本自己起现场，所以每个用例约一分钟，并且要空闲端口。它保留运行目录；不要按进程名杀。
- 标题失败若落在 `run.end` 之后，记录里会留一个 `streaming` 的静默步骤：运行门禁丢掉了后台
  清理的写入。界面不受影响，因为 part 是静默的。`title-failure` 用例让标题在回复仍在流式时
  失败，那才是本页要证的清理路径。
- 挂载的插件钩子扩展会在插件钩子触发时调用 `api.stream.signal`。`wire` 用例使用没有插件钩子
  的纯文本现场，所以看不到瞬态帧并报 `BLOCKED`。这个纯文本现场若出现帧，仍然算意外并失败。
- 降级卡片只证明「未注册」这条路。插件在运行时注册的视图在本版本没有 story，也没有真实生产者。
