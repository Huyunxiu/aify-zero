# 子代理续跑

子代理活得比起始它的那个回合久。这个文件讲：一句话排进队列之后，孩子第一轮跑完时打开的
那一轮，以及那一轮装配到什么配置。

> 中文副本。以 [`subagent-continuation.md`](./subagent-continuation.md) 为准。

## 子特性

- 一句话可以以排队待办项的形式等一个正在跑的子代理。正在跑的回合不会领走 `run-boundary`
  的行，所以这一行等下一轮。
- 孩子的某一轮跑完时还有待办项，就为它多开一轮。
- 那一轮按父会话最新的 payload 重新装配父会话。模型用父会话最新的，不是孩子第一轮用的那个。
- 孩子跨这次重建保住自己的审批档位和子代理类型。
- 孩子跨这次重建保住自己的工具表：是它第一轮声明的那些，不是父会话的，也不是空表。

## 怎么走到它（用户视角）

现场按固定顺序应答，不读你打的字。按下单顺序发。

1. 发 `Start a subagent that reads the notes`。

   对的：孩子还在跑的时候，父会话就答出 `Started AGENT-1. It will report when it is done.`。
   折叠的步骤链下面出现 `Subagent` 卡片。孩子开口前等 25 秒。

2. 给孩子排一句话。浏览器里没有给子代理用的输入框，所以这一步走输入框 Queue 模式写的那条
   路由。先读出两个 id，再写这一行：

   ```bash
   API=$(jq -r '.apiUrl' .e2e/verify/current.json)
   TOKEN=$(jq -r '.token' .e2e/verify/current.json)
   PARENT=$(curl -s -X POST "$API/api/rpc/session/listSessions" \
     -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     -d '{"json":{"direction":"desc"}}' | jq -r '.json.sessions[0].id')
   CHILD=$(curl -s -X POST "$API/api/rpc/session/listSessionTranscript" \
     -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     -d "{\"json\":{\"sessionId\":\"$PARENT\",\"limit\":20}}" \
     | jq -r '.json.subagentStatuses | keys[0]')
   curl -s -X POST "$API/api/rpc/session/enqueueInboxItem" \
     -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     -d "{\"json\":{\"sessionId\":\"$CHILD\",\"dedupeKey\":\"manual-continuation\",\"mode\":\"followup\",\"model\":{\"providerId\":\"fake\",\"modelId\":\"fake-fast\"},\"turn\":{\"id\":\"manual-continuation\",\"type\":\"user\",\"createdAt\":0,\"status\":\"done\",\"content\":[{\"id\":\"manual-continuation-step\",\"type\":\"user\",\"createdAt\":0,\"status\":\"done\",\"content\":[{\"type\":\"text\",\"text\":\"Now report the second line.\",\"createdAt\":0}]}]}}}"
   ```

   对的：这一行在等。正在跑的回合不会领它。

3. 点输入框工具栏的档位按钮（`Edit`），选 `Read-only`。

   对的：按钮变成 `Read-only`。孩子自己那行仍然是 `edit`：它在创建时复制了父会话的档位，
   之后不再接受新的。

4. 在模型选择器里选 `fake-deep`，然后发 `One more question while the subagent works`。

   对的：出现 `Answered on the second model.`。父会话「最后跑一次的 payload」现在指向
   `fake-deep`。

5. 等孩子第一轮跑完。

   对的：第 1 步之后约 25 秒，孩子答出 `The notes hold two lines.`，接着为它多开一轮，答出
   `The second line says: second line.`。两条 `Subagent finished` 通知到达，父会话各答一句
   `Noted.`。

孩子那两句在自己的记录里，不在父会话里。在 `/sessions/<父会话 id>?subagent=<孩子 id>` 看，
或者读 `session/listSessionTurns`。

## 用现场驱动

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent-continuation
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature subagent-continuation
```

驱动脚本做上面五步，并通过 API 核持久化的事实。每行以 `+<秒>s` 开头，所以日志本身就是一条
时间线。逐条点名：

- `[drive] scene=<现场目录>` —— 这一趟的日志、数据库、请求体在哪。
- `session <父会话 id>` 与 `subagent <孩子 id> is running while the parent run is done` ——
  父会话的回合先收尾（`assistant-message` 上是 `done`），孩子那行仍然写着 `running`。
- `queued the sentence for <孩子 id> at the run boundary` —— API 回来的那一行是
  `run-boundary` 行，所以它在等。
- `the session posture is now readonly` —— 父会话的档位换了，孩子的没换。
- `the session ran one turn on fake-deep` —— 会话最新的 payload 换了。
- `the child holds the queued sentence as a turn of its own` —— 孩子读到了那一行。
- `child run 1: model=fake-fast policy=edit` 与
  `child run 2: model=fake-deep policy=edit` —— 重建拿到的是父会话的模型、孩子自己的档位。
- `the continuation read the queued sentence: The second line says: second line.` —— 第二轮答
  的就是那一句。
- `the continuation kept the child's subagent type and prompt` —— 提示词摘要与第一轮相同，且
  带着 `You are the exploration subagent.`。
- `continuation tools: <名字>` 与 `the continuation kept the child's own <n> tools` —— 声明的
  工具表就是第一轮那张：有 `read-file`，也没有 `FORBIDDEN_SUBAGENT_TOOLS` 挡住的那几个。
- `the parent answered 2 settlements, each in a turn of its own` —— 驱动找到两个通知轮和两个回答轮，
  并要求它们交替。按 step 计数的话，「同一轮里重试两次」也会通过，所以数的是轮。

- `the continuation used the parent's latest model (fake-deep)` 与
  `the child kept its frozen edit policy while the session moved to readonly` —— 第二轮的两个
  请求事实，读自 `session/listSessionTurns` 返回的那一步。无头用例改从供应商请求体里读同一
  个模型。

通过时最后一行是 `PASS subagent-continuation`。截图落在 `.e2e/verify/evidence/<时间戳>/`。

摘要背后的请求体在磁盘上，位于
`.e2e/runs/<时间戳>/data/sessions/<父会话 id>/requests/<sha256>`：

- `request.prompt.sha256` 指向这一步的系统提示词；
- `request.tools.sha256` 指向工具表，一条工具一项，带它的 schema。

同一条路径的无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent-continuation.e2e.ts
```

## 坑

- 场景用 `explore` 委派，不用 `general`。`general` 是类型丢掉时的兜底（`supervisor.ts` 的
  `definitionOf`），所以一个丢了类型的重建会写出同样的提示词、留下同样的工具，检查根本不会
  失败。用 `explore` 之后，类型一丢，两个摘要立刻变。
- 父会话自己回合里发出的 `send-message` **不是**这条路径。正在跑的孩子在下一个步边界领走
  那句话，在**同一轮里**多跑一步，于是用的是那一轮的模型和档位。只有排队行没人领，才会
  等下一轮。拿 `send-message` 当证据的通过，证的是步边界，不是续跑。
- 排队行上写的模型不是续跑解析出来的模型。行上写哪个模型都行，跑起来用的是父会话最新的
  payload。行上写 `fake-fast`、跑出来 `fake-deep`，这就是证据；驱动脚本故意用 `fake-fast`
  排队就是为了这个。
- 孩子的第一句等 25 秒。这段窗口是这一步排队、换档位、换模型所需要的。到了孩子已经落定
  才动手的通过，会以 `the subagent is <状态>, not running` 失败。
- `search-tools` 的目录要有 MCP 服务器：只有 MCP 工具是 `deferred`，目录列的就是这些。现场
  里没有 MCP 服务器，所以两轮目录都是空的。这个文件证的是声明的工具表，不是一次搜索的结果。
- 通知有两条，孩子每一轮一条。只等一条的通过会提前收工。
- 这个现场需要一台闲机器。孩子的 25 秒窗口是墙上时间，跟重活并发跑就会被拉长，可能到孩子已经
  落定了才动手。别把 `vp test` 和浏览器那趟并着跑；失败会写 `the subagent is <状态>, not running`。
