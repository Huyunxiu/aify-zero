# Server 运行时与数据库组装根

> 部分被 [ADR-0046](0046-one-mcp-host-owns-connections-and-credentials.zh.md) 取代：MCP 宿主现在是 `McpHost`。

> 中文副本。以 `0045-server-runtime-composition-root.md` 为准。

此前，`@workspace/db` 在模块加载时就直接建库（`export const db = createDb()`），而 `packages/server` 在模块顶层保留了七处加载期单例：`runtime.ts`（`SQLiteStore`、`agentRunner`、`timerScheduler`、`outboxDispatcher`）、`jobs.ts`（`JOB_REGISTRY`）、`sandbox/registry.ts`、`outbox/channels.ts`、`mcp/registry.ts`、`mcp/oauth.ts` / `mcp/credentials.ts` 以及 `auth.ts` / `auth-store.ts`。此外，`config.ts` 中的路径辅助函数直接读取 `process.env.AIFY_DATA_DIR` 与 `homedir()`，路由层散布了 16 处 `new SQLiteStore()`，而 `bot.delete.ts` 被迫从 `bot.service.ts` 拆出，只为打断 `runtime.ts` -> `session/agent.ts` -> `bot.service.ts` -> `runtime.ts` 的模块导入环。正因为导入数据库或服务端包就会立即连库，13 套测试和进程入口不得不先改写 `process.env.DATABASE_URL` 再用动态 `import()` 加载模块。

本次决定移除 `@workspace/db` 与 `@workspace/server` 中的导入期建连和模块级可变状态：

- `@workspace/db` 彻底变为无导入副作用的模块。调用方通过 `createDb(options)` 显式创建 `Database` 句柄，并将其传给 `migrateDb(db, options)` 与 `closeDb(db)`。
- `createServerRuntime({ db, dataDir, ... })` 作为单一深模块，在统一的 `start / stop` 接口后集中持有同一份 `SQLiteStore`、`AgentRunner`（ADR-0013）、`JobRegistry`、`SandboxRegistry`、`OutboxChannels`、`OutboxDispatcher`、`TimerScheduler`、`McpRuntime`（ADR-0001）、`AuthStore` 与 `DataPaths`。
- 调用方拥有 `Database` 的生命周期（由 `startServer` 或测试夹具打开、按 ADR-0006 执行迁移并在结束时关闭 `db`）。`runtime.stop()` 负责停止调度器、关闭 `AgentRunner`、释放缓存的 `Sandbox` 句柄并关闭 `McpManager` 连接，但不关闭外部传入的 `db`。
- `createAppRouter(runtime)` 在 `createApp({ runtime, ... })` 内部用显式运行时依赖组装 oRPC 路由，`attachWebSocket(server, { runtime, ... })` 也采用同一显式运行时接缝，不留任何全局兜底。
- 将 `deleteBot` 合并回 `bot.service.ts`，并删除 `jobs.ts`。

## 曾考虑的选项

- **保留模块级默认 `db` 或让 `createApp` 的 `runtime` 参数可选**：改动更小，但调用方与测试容易在漏传参数时悄然回落到 `~/.aify-zero`，而不是在接缝处立刻暴露问题。
- **让 `createServerRuntime` 内部自行建库、迁移并关闭 `db`**：会把表结构前置条件（ADR-0006 中的 `migrate: false`、启动前的测试造数）与运行时生命周期混在一起。
- **只把 `AgentRunner`、`JobRegistry`、`SandboxRegistry` 与 `OutboxChannels` 收进 `ServerRuntime`，保留 MCP 与 `AuthStore` 为全局单例**：并发测试里仍会出现跨实例状态串扰，且 `McpManager` 的关闭仍游离在 `runtime.stop()` 之外。
- **保留静态 `appRouter` 并把 `runtime` 放进每次请求的 oRPC `Context`**：虽能维持静态路由对象，但会污染纯请求上下文（`requestId`、`logger`、`language`、`signal`），并迫使只测过程逻辑的单测也去构造完整运行时。
- **无副作用 `createDb` + 调用方拥有 `db` + 单一 `createServerRuntime` + `createAppRouter(runtime)`（选中）**：让每道接缝保持显式，一次性清掉 13 套测试的动态导入绕行和 16 处零散 `new SQLiteStore()`，并允许同一进程内并存多个完全隔离的运行时实例。

## 后果

- 导入 `@workspace/db` 或 `@workspace/server` 不再触发任何磁盘或数据库 I/O；`apps/server/src/index.ts` 与 `packages/db/src/baseline.ts` 恢复静态导入。
- `createApp` 与 `attachWebSocket` 强制要求传入 `runtime`；不依赖持久化 SQLite 的测试通过 `packages/server/tests/helpers.ts` 构造轻量的 `:memory:` 运行时。
- `startServer` 支持可选注入 `db` 与 `dataDir` 以便嵌入使用，且只在它自己建库时负责关闭该 `db`。
- `packages/ui` 仍从 `@workspace/server/routers/index` 按类型导入 `AppRouterClient`，前端代码无需改动。
