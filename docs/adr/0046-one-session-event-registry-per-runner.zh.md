# 每个运行器一个会话事件注册表

> 中文副本。以 `0046-one-session-event-registry-per-runner.md` 为准。

一次运行的事件路径原先由两个注册表分担。`StreamEventRegistry` 按流 id 索引活着的运行，为了
按会话找到运行而线性扫描索引，为每次运行缓冲事件、向每个运行的读者分发给，并导出进程级单例
`STREAM_REGISTRY`。`SessionEventRegistry` 为每个会话持有一条通道，给事件编号，为重连的读者
重放仍在跑的那次运行，并导出进程级单例 `SESSION_EVENTS`。两份缓冲都在同一个 `turn.start`
清空，也遵循同一条重放规则。按运行提供的 `readable()` 没有任何生产调用方，只有它自己的测试
在用。`AgentRunner` 早已让两份注册表随实例存在（ADR 0013），但 `createSessionAgent` 在调用方
没给子代理工厂时会回落到 `STREAM_REGISTRY`，所以全局单例实际上仍有第二个拥有者。

本次决定把两份注册表合并成 `packages/agent/src/session-events.ts` 里的一个
`SessionEventRegistry`：

- 一张 `Map<sessionId, RunHandle>` 就是运行索引。`run(sessionId)` 是 O(1)，流 id 留在句柄上
  供协议使用。
- `registerRun` 在通道上开始一次运行并抽流。`finishRun` 释放 agent 并把这次运行移出索引。
  `reportFailure` 记录一次还没有流就失败的运行。`subscribe` 与 `forget` 的含义不变。
- 会话通道持有唯一的一份事件缓冲。按运行的缓冲、按运行的订阅者集合和 `readable()` 一并删除。
- 通道的 `run.end` 仍是运行的边界：源流关闭时由抽流循环发出。`finishRun` 永不发它，并且可以
  安全地调用两次。
- `AgentRunner` 持有这一个注册表。`createSessionAgent` 不再回落到进程全局：子代理工具组开启
  时，调用方必须传入 `subagentFactory`。`AgentRunner` 会传；独立调用方用
  `createSubagentFactory` 配上自己的注册表。

## 曾考虑的选项

- **保留两个注册表，只删 `readable()`**：改动更小，但会话通道已经持有缓冲和重放规则，按运行
  的那一份会继续做同一批事实的第二个权威。
- **合并缓冲但保留两个类**：去掉了重复缓冲，却为一个概念留下两个名字、两张索引，线性扫描也
  还在。
- **为独立工厂的兜底保留进程全局**：直接调用 `createSessionAgent` 的装配不用改，但每个新运行器
  会共享同一条事件序号和同一张运行索引，同进程里的两个运行器会互相破坏。
- **合并后的注册表按流 id 建索引**：没有顶替的边界问题，但客户端驱动的每次查询都从会话 id
  开始，仍然要扫描，而这正是本次要消掉的成本。
- **按会话建索引、用运行句柄收尾的单一注册表（选中）**：一份缓冲、一张索引、每个运行器一个
  拥有者，测试面就是调用方使用的同一个接口。

## 后果

- 一个会话的事件路径只有一份缓冲和一组订阅者。迟到的读者仍从 `run.start` 拿到仍在跑的那次
  运行；已结束的运行仍只从会话记录重放。
- `AgentRunner` 与 `SubagentSupervisor` 以常数时间找到活着的运行。
- 通道用一个内部 token 标识自己正在展示的运行，而不是运行 id。子会话把会话 id 当作运行 id，
  所以连续两次子运行会共用一个；token 让旧运行的迟到收尾关不掉新的运行。
- `finishRun` 是幂等的。运行器的 `onFinish` 会等运行句柄，所以即使生产者在 `agent.stream`
  兑现之前就收尾，agent 也会被释放；抽流循环再调用一次作为兜底。顶替活着的运行会中止旧运行，
  所以永不关闭的源流不会把它的 agent 一直留着。
- `packages/agent` 导出 `SessionEventRegistry` 与 `RunHandle` 类型。它不再导出
  `StreamEventRegistry`、`StreamEventEntry`、`STREAM_REGISTRY` 与 `SESSION_EVENTS`，
  `stream-registry.ts` 被删除。
- 子代理工具组开启却没有给 `subagentFactory` 时，`createSessionAgent` 在装配处失败。不用子代理
  的调用方关闭该工具组。
- 运行器与监管器的测试穿过 `SessionEventRegistry`；旧的按运行 `readable` 测试被删除，重放、
  缓冲重置、多读者、顶替与迟到注册的用例改走 `subscribe` 与 `AgentRunner`。
