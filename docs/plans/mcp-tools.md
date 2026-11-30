# MCP tool support plan

Let the model in a session use the tools that an MCP server provides. The scope is tools
only: resources, prompts, and sampling are out.

## Decisions

| Decision             | Result                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| Transport            | stdio and Streamable HTTP (the SDK's `sse` is also available)                                   |
| Configuration place  | `userSettings.mcpServers`, one global list                                                      |
| Connection owner     | Shared at process level, see [ADR-0001](../adr/0001-mcp-connections-shared-across-sessions.md)  |
| Code location        | `packages/agent`; the host injects the configuration                                            |
| Tool name            | `server-name__tool-name`                                                                        |
| Exposure             | Register all, but only in the tool catalog by default, see [tool-catalog.md](./tool-catalog.md) |
| Default approval     | Read-only annotations pass automatically; the rest ask; `destructiveHint` always asks           |
| Connection failure   | The session starts as usual, the tools are missing, the status shows on the settings page       |
| Result content       | Text and structuredContent only; truncate above 256 KB                                          |
| Configuration effect | Reconnect at the next turn; do not interrupt a turn in progress                                 |
| Server description   | Use tool descriptions only; do not use the server's `instructions`                              |

## Dependencies

`@ai-sdk/mcp` is in `node_modules` as a transitive dependency and is not declared. Add it
to the catalog and to `packages/agent/package.json`. Also declare `zod`: the existing tools
already import it, but it is not in `dependencies`.

## Data structure

```ts
type McpServerConfig = {
  id: string; // stable id; a rename does not change it
  name: string; // tool name prefix; unique; [a-z0-9_-]
  enabled: boolean;
  autoApprove: boolean;
  transport:
    | {
        type: "stdio";
        command: string;
        args: string[];
        env: Record<string, string>;
        cwd?: string;
      }
    | { type: "http"; url: string; headers: Record<string, string> };
};
```

`transport` is a discriminated union, so stdio and http fields cannot mix. The schema
lives in `packages/agent/src/mcp/config.ts` and `settings.schema.ts` references it
directly, so there is one definition.

## Modules

| Path                                                       | Responsibility                                                                                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/agent/src/mcp/config.ts`                         | The zod schema and the defaults of `McpServerConfig`                                                                                                    |
| `packages/agent/src/mcp/connection.ts`                     | One server: connect, handshake, list tools, call, close, start timeout                                                                                  |
| `packages/agent/src/mcp/manager.ts`                        | Process-level manager: lazy connection, lease reference count, status table, idle disconnect after 5 minutes, failure cache, configuration invalidation |
| `packages/agent/src/mcp/tool.ts`                           | Wrap an MCP tool as a local tool: prefix, read annotations, normalize the result, truncate                                                              |
| `packages/agent/src/extensions/mcp.ts`                     | `McpExtension`: borrow a lease and register tools in `init`; `dispose` only returns the reference                                                       |
| `packages/server/src/mcp/host.ts`                          | Host: credentials, pending authorization flows, process-level manager, change reconciliation                                                            |
| `packages/server/src/session/agent.ts`                     | Pass the configuration and the singleton to the `extensions` of `createSessionAgent`                                                                    |
| `packages/server/src/serve.ts`                             | Close the manager at shutdown and collect the child processes                                                                                           |
| `packages/server/src/routers/settings/settings.schema.ts`  | The `mcpServers` field                                                                                                                                  |
| `packages/server/src/routers/settings/settings.service.ts` | Hand the save to the host for the cross-scope check and the reconciliation                                                                              |

## Request flow

**Save the configuration**: `setting.update` → the host checks duplicate names and ids
and reconciles (drop tokens, replace a generation, or close) → write the `dict` table →
the UI refreshes the status.

**New turn**: `buildSessionAgent` reads the settings → `new McpExtension({ manager, servers })`
→ `init` calls `manager.acquire(server)` for each `enabled` server → gets a lease
(`{ status, tools }` plus `callTool` and `release`) → registers each successful tool as
`name__tool`. A failure only records a status and does not throw; a failed server also gets
a lease, so the return path stays one path.

**Tool call**: `step-runner` removes `execute` and starts the stream → the model returns
tool calls → the whole batch goes through `pre_tool_call` and approval →
`executeToolCalls` runs the wrapped tools → the lease's `callTool()` →
`CallToolResult` → `ToolOutput`.

## Approval rules

| Annotation              | `autoApprove` off | `autoApprove` on |
| ----------------------- | ----------------- | ---------------- |
| `readOnlyHint: true`    | pass              | pass             |
| no annotation           | ask               | pass             |
| `destructiveHint: true` | ask               | ask              |

An annotation is a third-party claim and is treated as untrusted; a missing annotation
counts as destructive.

## Tool names and conflicts

`${server.name}__${tool.name}`. The server name is checked for uniqueness and character
set when it is saved, so the prefix cannot be ambiguous. The duplicate-name check after
registration rejects a tool with a duplicate name; the tool is logged and skipped, and the
other tools are not affected.

## Result mapping

- Text in `content` and `structuredContent` go to the model.
- image, resource, and other binary content become one line that names the type and the
  size. `metadata` keeps only the type, the MIME, and the byte count: storing the base64
  text in SQLite makes every step carry hundreds of KB.
- A single result above 256 KB is truncated, with "truncated, narrow the arguments" at
  the end.
- When `isError` is true, the result returns `code: "error"` and the model reads the
  error text.

## UI

**Settings page**: add a fourth item, "MCP servers", to the `nav` of `settings.tsx`, and
copy the shape of `model-settings.tsx`: list + Switch to enable + Pencil to edit + Trash
with a confirm + one Dialog for both create and edit. Each row shows a status dot, the tool
count, and the failure reason. The edit dialog has "Test connection". `env` and `headers`
are edited by line and stored in plain text in `dict`, the same as the existing `apiKey`,
which is also a plain input.

**Session panel**: add a fallback branch to the if chain in `assistant-message.tsx`, so
any unmatched tool renders as a generic panel (icon + tool name + INPUT/OUTPUT + approval
buttons). The MCP tool title is `server name · tool name`; no badge is added, because the
name already names the source.

**Text**: use `settings.*` in `common.json`, in both en-US and zh-CN.

## Step-by-step implementation

1. Dependencies and schema: the catalog, `packages/agent/package.json`, `config.ts`, and
   the settings schema. Check: `vp check` passes and the settings can be stored and read.
2. Connection and tool wrapping: `connection.ts` and `tool.ts`. Check: an in-memory
   transport unit test covers the handshake, the tool list, the call, the result mapping,
   the truncation, and the annotation mapping.
3. Manager: `manager.ts`, with the reference count, the idle disconnect, the failure
   cache, and the invalidation. Check: unit tests with a fake clock.
4. Wiring: `McpExtension`, the server singleton, the `buildSessionAgent` arguments, and
   the shutdown cleanup. Check: one stdio smoke test that starts a real child process and
   confirms that it is killed at exit.
5. Settings page: the nav item, the list, the edit Dialog, the test connection, the i18n.
6. Panel rendering: the fallback branch, the MCP panel, the approval buttons.

Steps 1 to 4 do not touch the UI and can merge alone; 5 and 6 can run in parallel.

## Risks

- **Child process leak**: shutdown, an abnormal exit, and a failed connection to one
  server must all collect the process. The manager cannot guarantee cleanup at process
  exit, so do it only on the normal close path in `serve.ts`, and give the child process a
  timeout kill.
- **Registration on every turn**: the tool snapshot comes from the manager cache; `init`
  only registers synchronously and does not connect again.
- **Context growth**: registering all tools means the tool count goes into the prompt
  directly. The status line shows the tool count per server and warns above 50, but does
  not disable automatically.
- **Third-party text**: tool descriptions go into the prompt as they are, uncontrollable.
  v1 accepts this.

## Implementation record

Differences between what landed and the plan above:

- The transport has `sse` in addition: the SDK's remote configuration already supports
  both `http` and `sse`; it is only one value in the configuration.
- The binary content does not enter `metadata` as raw text; only the type, the MIME, and
  the byte count stay. The plan said "raw text into metadata", which would write base64
  into the storage of every step.
- The reference count lives on the lease, not on the server id. A configuration change
  makes a new generation replace the old connection, but an old lease is still in the hand
  of a running turn; a return by id would count against the new connection. The old
  generation closes at the last `release`, and `invalidate()` no longer clears the tool
  table, because a running turn would then hit `not connected` and approval would abstain
  and pass when it cannot find the annotation.
- Apart from the character set, the server name also rejects `__` and a trailing `_`:
  they collide with the tool name separator, the split then gets the wrong server name,
  and approval cannot find the annotation.
- A duplicate name or id is stopped when the settings are saved
  (`MCP_SERVER_DUPLICATE`), and the dialog also checks the duplicate name first. As a
  result, `findMcpServerProblems` in `config.ts` has a caller in src and is no longer used
  by tests only.
- `env` and `headers` are not password fields: `apiKey` in this repository is also a plain
  input, and a mask on these two fields would give the same kind of secret two editing
  paths. They do not show in the list and appear only in the edit dialog.
- The result truncates by 256 KB only, with no separate line limit: the byte count bounds
  the line count, and one more limit would only make the truncation message state the
  wrong reason.
- The INPUT/OUTPUT skeleton became one component: eleven tool branches each copied the
  copy button, the approval bar, and the error block, and differed only in the title, the
  icon, and the middle part (the diff of edit-file, the rich text result of task).
- The status labels narrow to `McpServerStatus`, so a wrong key fails at compile time.
  When the tool count is above 50, a row hint says that it occupies the prompt, but the
  server is not disabled automatically.
- `ensureUserSettings` now runs the schema on the settings it reads. The defaults of a new
  field are added only here; otherwise an old setting has no `mcpServers` and the caller
  gets `undefined`.
- The smoke test brings its own stdio server (`tests/mcp/fixtures/echo-server.mjs`, about
  80 lines) and adds no dependency.

## Not done

resources, prompts, sampling; a `tools/list_changed` listener; a per-tool switch;
configuration per project or per agent; rich media from an MCP tool result back into the
model.

OAuth was added later, see [mcp-auth.md](./mcp-auth.md).
