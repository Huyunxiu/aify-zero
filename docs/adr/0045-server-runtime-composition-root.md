# Server Runtime and Database Composition Root

> Superseded in part by [ADR-0047](0047-one-mcp-host-owns-connections-and-credentials.md): the MCP host is now `McpHost`.

Previously, `@workspace/db` opened a database connection on module import (`export const db = createDb()`), and `packages/server` held seven module-level singletons initialized at load time: `runtime.ts` (`SQLiteStore`, `agentRunner`, `timerScheduler`, `outboxDispatcher`), `jobs.ts` (`JOB_REGISTRY`), `sandbox/registry.ts`, `outbox/channels.ts`, `mcp/registry.ts`, `mcp/oauth.ts` / `mcp/credentials.ts`, and `auth.ts` / `auth-store.ts`. In addition, path helpers in `config.ts` read `process.env.AIFY_DATA_DIR` and `homedir()` directly, sixteen `new SQLiteStore()` calls sat across routes, and `bot.delete.ts` split off from `bot.service.ts` to break a module import cycle (`runtime.ts` -> `session/agent.ts` -> `bot.service.ts` -> `runtime.ts`). Because importing the database or server opened a connection immediately, 13 test suites and process entrypoints had to mutate `process.env.DATABASE_URL` and load modules with dynamic `import()`.

This decision removes import-time connections and module-level mutable state across `@workspace/db` and `@workspace/server`:

- `@workspace/db` becomes side-effect-free. Callers open an explicit `Database` handle with `createDb(options)` and pass that handle to `migrateDb(db, options)` and `closeDb(db)`.
- `createServerRuntime({ db, dataDir, ... })` is the single deep module that owns one shared `SQLiteStore`, `AgentRunner` (ADR-0013), `JobRegistry`, `SandboxRegistry`, `OutboxChannels`, `OutboxDispatcher`, `TimerScheduler`, `McpRuntime` (ADR-0001), `AuthStore`, and `DataPaths` behind one `start / stop` interface.
- The caller owns the `Database` lifecycle (`startServer` or test fixtures open, migrate per ADR-0006, and close `db`). `runtime.stop()` stops schedulers, shuts down `AgentRunner`, disposes cached `Sandbox` handles, and closes `McpManager` connections, without closing the caller-owned `db`.
- `createAppRouter(runtime)` assembles oRPC routes with explicit runtime dependencies inside `createApp({ runtime, ... })`, and `attachWebSocket(server, { runtime, ... })` takes the same explicit runtime seam, with no global fallback.
- `deleteBot` merges back into `bot.service.ts` and `jobs.ts` is removed.

## Considered Options

- **Keep module-level default `db` or optional fallback in `createApp`**: smaller diff, but callers and tests can silently fall back to `~/.aify-zero` instead of failing at the seam when a runtime or database handle is omitted.
- **Let `createServerRuntime` open, migrate, and close `db` internally**: blurs ownership between schema preconditions (`migrate: false` in ADR-0006, test seeding before runtime start) and runtime lifecycle.
- **Keep only `AgentRunner`, `JobRegistry`, `SandboxRegistry`, and `OutboxChannels` in `ServerRuntime` while leaving MCP and `AuthStore` global**: leaves cross-runtime state leaks in parallel tests and keeps `McpManager` shutdown outside `runtime.stop()`.
- **Pass `runtime` through per-request oRPC `Context` on a static `appRouter`**: keeps a static router object, but pollutes pure request metadata (`requestId`, `logger`, `language`, `signal`) and forces procedure unit tests to construct full runtimes.
- **Side-effect-free `createDb` + caller-owned `db` + one `createServerRuntime` + `createAppRouter(runtime)` (selected)**: keeps every seam explicit, eliminates all 13 test dynamic-import workarounds and all 16 scattered `new SQLiteStore()` constructions, and lets multiple isolated runtimes share one process.

## Consequences

- Importing `@workspace/db` or `@workspace/server` performs no filesystem or database I/O; `apps/server/src/index.ts` and `packages/db/src/baseline.ts` use static imports.
- `createApp` and `attachWebSocket` require `runtime`; tests without persistent SQLite pass a lightweight `:memory:` runtime from `packages/server/tests/helpers.ts`.
- `startServer` accepts optional `db` and `dataDir` for embedding and closes only a database handle it opened itself.
- `packages/ui` keeps importing `AppRouterClient` as a type from `@workspace/server/routers/index` with no client changes.
