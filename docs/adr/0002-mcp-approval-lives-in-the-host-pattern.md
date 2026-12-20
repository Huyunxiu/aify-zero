# MCP tool approval lives in the host approval adapter, not in `pre_tool_call`

`createMcpApprovalAdapter` returns an `ApprovalAdapter`. `packages/server` passes it at
the `approvalAdapter` seam of `createSessionAgent`; `createApprovalPattern` composes it
with the Approval Policy into a `ToolApprovalPattern`. `McpExtension` registers tools,
but it does not register an approval hook.

The reason is how a sub session inherits: `createSubagent` copies the parent's
`agent.tools` and `toolApprovalPattern`, and it does not copy hooks that an extension
registered (see `subagent/create.ts`). If approval ran in `pre_tool_call`, a sub session
would have no handler and would run an MCP tool with no decision — including a
destructive tool, without asking.

The cost: approval rules and tool registration live on two layers. `McpExtension` owns
"which tools exist"; the MCP approval adapter owns "may the call run". Both use the
same manager, so the adapter still finds the annotations by tool name only.

## Consequences

- `resolveTool` must find the annotations when the tool is called: it reads the tool
  table that the manager already filled at assembly.
- A new approval source (for example, a project-level allow list) must also join the
  host's composition function. Do not expect an extension hook to supply it.
