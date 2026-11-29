# 运行器属于 agent 包

> 中文副本。以 [`0013-runner-belongs-to-agent.md`](./0013-runner-belongs-to-agent.md) 为准。

会话的推进过去放在 `packages/server`：`SessionLifecycle` 负责开回合、恢复审批、停止、压缩和
fork，`SessionRunner` 负责从收件箱取件、暂停和唤醒，启动恢复写在 `serve.ts`。`packages/agent`
只包含单次运行的循环。结果是想复用 agent 的调用方必须把这三层重写一遍，而服务端又反过来深
引用 agent 的内部对象（`AgentSession`、`STREAM_REGISTRY`、`AgentInbox` 与恢复模块）。

这个决定把会话的推进收回 `packages/agent`，对外只留一个入口：`AgentRunner`。它拥有收件箱循环、
暂停与唤醒控制、启动恢复、会话操作（`createSession`、`resume`、`stop`、`compact`、`fork`、
`delete`），以及实例级的 `SubagentSupervisor`。

最初运行器内部保留了 `SessionLifecycle`，并且由宿主传入 `buildAgent` 工厂，导致 `AgentRunner`
要把七个运行时内部对象（`store`、经 `subagentFactory` 包装的 `streams`、`notices`、`jobs`、
`steering`、`session` 和 `approvalPolicy`）传出给宿主，只是为了在 `createSessionAgent` 里再收回来。
后续的深化（AIFY0-149）把 `SessionLifecycle` 直接合并进 `AgentRunner`，删掉死路径
`SessionLifecycle.create()`，并反转宿主接缝：宿主改为提供只返回宿主自有 `SessionHostConfig`
事实的 `resolveHost`，`AgentRunner` 把所有运行时内部对象留在 `packages/agent` 内部并自行调用
`createSessionAgent`。

## Considered Options

- **留在 server，只加公开入口**：改动最小，但服务端仍然持有 agent 领域逻辑，SDK 调用方仍需重写会话推进。
- **拆成 `AgentRunner` + `AgentSessions`**：运行器只管“什么时候跑”，`AgentSessions` 管 `create` / `fork` / `compact`。语义更窄，但调用方和服务端路由要在两个公开入口之间协调。
- **一个 `AgentRunner`（选中）**：`AgentRunner` 把收件箱循环与会话操作收进同一个公开入口，加深模块深度，并把「运行器」的外延扩展为拥有会话推进与运行锁。

## Consequences

- 服务端不再直接起跑。HTTP 路由只写收件箱、唤醒运行器，或调用 `AgentRunner` 的 `resume` / `stop` / `compact` / `fork` / `delete`。服务端只提供返回宿主事实的 `resolveHost`（`resolveSessionHost`），不再构造 `Agent`。
- `AgentRunner` 是实例，不是进程单例。每个实例持有自己的 `SessionEventRegistry` 和 `SubagentSupervisor`；同一个会话必须只路由到同一个实例，否则锁会分裂。**这一句由 ADR 0046 取代**：两份注册表现在是一份。
- 启动恢复在 `AgentRunner.start()` 内完成。它永不 reject：恢复失败写进启动报告和日志，下一次启动再试。
- 运行时测试位于 `packages/agent/tests/runtime/runner.test.ts` 与 `packages/agent/tests/runtime/public-api.test.ts`，直接穿过 `AgentRunner` 公开接口验证，不再针对私有的 `SessionLifecycle` 接缝测试。服务端只保留 HTTP、存储适配器与宿主解析测试。
- `运行器`（`Runner`）与 `暂停`（`Paused`）的词条保存在 `packages/agent/GLOSSARY.md`。
- 运行器仍是单进程实现：唤醒与暂停状态都在内存里，跨进程互斥不在本决定范围内。
- `fork` 不起跑，但留在 `AgentRunner` 上，这是换取单一入口的代价。
