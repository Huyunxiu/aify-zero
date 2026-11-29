# One MCP Host owns connections, credentials, and change reconciliation

The `mcp/` directory held six shallow modules: a connection runtime, a credential store, a
credential cleanup rule, an OAuth provider factory, a callback handler, and a validation
rule. Four callers had to keep them in order: user settings, the Bot service, Bot deletion,
and the MCP router.

The order drifted. A change to the global MCP servers called `invalidate()` on every
connection and never called `removeServer()`. A deleted global MCP Server therefore kept its
connection until the idle timer or the process end. The same call also forced every
unchanged server, including Bot-private servers, to reconnect at the next turn. A change to
a Bot did remove the connection of a deleted server and did invalidate only the changed
server. Two callers, two rules.

The drift had a second cost. `settings.service.ts` imported the Bot repository to read the
scope for the uniqueness check, and `session/agent.ts` imported a value from
`bot.service.ts` to resolve the effective server list.

## Decision

`createMcpHost` in `packages/server/src/mcp/host.ts` is the one interface of the MCP
subsystem. It owns the credential store, the pending Authorization flows, the provider
factory, and the process-level `McpManager`. It exposes the manager for session assembly and
approval rules only, because the agent package types that seam as `McpManager`.

`assertUnique` holds the cross-scope rule: an id is unique across the global servers and the
private servers of every active Bot, and a name is unique only inside one Bot's effective
set (inherited globals plus private servers). Callers supply the scope snapshot, because
`createBot` must check a Bot that is not stored yet.

`reconcile(previous, next)` holds the change rule:

- a server that left the configuration loses its tokens, its pending flows, and its
  connection;
- a disabled server loses its connection and keeps its tokens, so re-enabling it does not
  ask the user to authorize again; if its URL, transport, or auth mode also changed, its
  tokens go as well;
- a server whose URL, transport, or auth mode changed loses its tokens and gets a new
  connection;
- a server whose other fields changed keeps its tokens and gets a new connection;
- an unchanged server keeps its connection.

Callers reconcile before they store the new configuration. If the store fails, tokens and
connections already moved in the safe direction: no new address can use an old token, and
the next successful save converges the rest.

The pure resolution helpers (`parseBotMcpConfig`, `selectInheritedGlobalMcpServers`,
`resolveBotPrivateServers`, `resolveEffectiveMcpServers`) move to
`packages/server/src/mcp/effective.ts`. They take the Bot's environment and workspace
directly, so `session/agent.ts` no longer imports from `bot.service.ts`.

## Considered Options

- **Keep the six modules and add a thin coordinator.** The interface stays as large as the
  implementation, and the drift returns at the next caller that sequences the steps by hand.
- **Let the agent `McpManager` own credentials and reconciliation.** ADR-0001 makes it a
  process-level connection manager. It would need the settings store and the Bot scope, and
  the agent package would depend on server configuration.
- **Keep the host in `bot.service.ts`.** Global settings also need it, so the
  `settings → bot` dependency returns.
- **Let the host store settings and Bot rows.** The settings and Bot modules own their
  storage; a second writer blurs that ownership.
- **Reconcile after the store write.** A failed token delete then stays until someone saves
  a different configuration, because the next save has `previous === next`.

## Consequences

- A deleted global MCP Server closes its connection. An unchanged server keeps its
  connection and its generation. `McpManager.invalidate()` is removed, so no caller can mark
  every connection stale again; the only invalidation is per server.
- This decision replaces the `McpRuntime` ownership sentence in ADR-0045.
- `createMcpHost` accepts a caller-supplied connection factory. It is production API: the
  default opens the real transport, and a caller that owns a different transport can pass
  its own.
- A Bot environment change goes through `reconcile` on the resolved stdio servers, so the
  separate stdio invalidation loop is gone.
- The loopback callback and the redirect URL stay with the host. ADR-0003 is unchanged;
  ADR-0001 is unchanged.
- Two concurrent configuration writes can pass `assertUnique` at the same time, because the
  host does not own the settings and Bot writes and cannot serialize them. The duplicate
  surfaces as `MCP_SERVER_DUPLICATE` on a later save, or as overwritten tool names at
  runtime. A single-user local server accepts this limit.
- `McpRuntime`, `validate.ts`, and `credentials-cleanup.ts` are gone. `credentials.ts` stays
  as the SQLite adapter behind the host; `oauth-callback.ts` stays as the module of the
  loopback route.
- `packages/server/tests/mcp-host.test.ts` replaces the tests of the removed leaf functions.
  It drives the host interface with a real `McpManager`, fake connections, and a real SQLite
  database.
