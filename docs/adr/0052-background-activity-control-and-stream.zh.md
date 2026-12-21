# 后台活动控制与实时事件流

> 中文副本。以 `0052-background-activity-control-and-stream.md` 为准。

单个会话在单次请求之外可以持有或运行三类 `Background Activity（后台活动）`：落在 `session` 表里的 `Subagent`、由内存 `JobRegistry` 管理的 `Job`，以及落在 `timer` 表里待触发的 `Timer`。此前只有模型循环能列举或停止它们。在会话面板中，用户需要一个统一入口查看全部三类活动，在主会话空闲时也能收到实时状态变化，实时查看 `Job` 输出流，并由人工手动停止、终止或取消单个单元。

## 决策

- **轻量活动快照作为瞬态事件通过 `Session Event Stream` 推送。** 新增 `activity` 事件，向当前在线订阅者推送单条新增/更新或移除快照（`subagent`、`job` 或 `timer`），即使主会话当前没有正在进行的 `Run` 也能送达。该事件不写入 `Session Event Log`，也不进入内存 `Run` 的重放缓冲；客户端建连或重连后通过聚合接口 `GET /sessions/{sessionId}/activities` 对齐状态。高频刷屏的 `Job` 输出不进入主 `Session Event Stream`。
- **人工停止、终止与取消保持静默。** 当用户手动停止运行中的 `Subagent`、终止运行中的 `Job` 或取消 `Timer` 时，只更新终态或删除条目，不向拥有者会话的收件箱投递 `Completion Notice`，也不会唤醒处于空闲状态的拥有者会话。（此前 `JobRegistry.kill` 只在模型自杀时抑制通知，人工终止仍会投递。）
- **基于 `readAt` 通过独立 SSE 流向人展示原始 `Job` 输出，不触碰模型游标。** `GET /sessions/{sessionId}/jobs/{jobId}/output` 从 `fromByte` 起按真实到达顺序推送 `stdout`、`stderr` 和 `log` 分块及状态变更，结算时以携带结构化 `result` 的 `done` 事件收尾。大模型看到的裁剪版本继续保留在回合步骤链里；人工盯输出绝不会帮模型提前消费未读字节。
- **`Job` 一期继续复用内存 `JobRegistry`，对外使用面向持久化的稳定摘要结构。** `Subagent` 与 `Timer` 直接按 `parentSessionId` / `sessionId` 读 SQLite 表（严格隔离 `Fork` 源会话）；`Job` 一期从 `JobRegistry` 读取并使用稳定摘要结构，方便后续补齐 `job` 持久化台账表时无痛兼容升级。

## 备选方案

- **一期立即建 SQLite `job` 台账表。** 暂缓。在面板 UI 上线前提前引入迁移、启动清理僵尸行和历史日志文件读取会扩大变更面；稳定摘要结构已保留零破坏升级路径。
- **人工停止 `Subagent` 或终止 `Job` 后向主助理投递通知并唤醒会话。** 已拒绝。人工点停属于用户主动干预，意外自动唤醒 AI 会产生非预期的回复与额度消耗。
- **把 `Job` 输出混入主 `Session Event Stream`，或向人展示模型裁剪后的文本。** 已拒绝。命令日志会淹没主会话事件流，而走模型游标会消耗模型尚未读取的输出字节。

## 后果

- 前端只需请求一次 `GET /sessions/{sessionId}/activities`（子代理暂不分页）即可拿齐三类状态，并在主会话空闲时继续通过既有会话 SSE 保持最新。
- 人工通过 UI 终止 `Job`（`killOrigin = "human"`）后不再触发 `Completion Notice`；模型后续调用 `job-list` 或 `job-output` 仍能看到 `killed` 状态与 `stopped by user` 说明。
- 一期下服务重启会清空内存 `JobRegistry` 中的 `Job` 记录，直到后续接入持久化 `job` 表。
