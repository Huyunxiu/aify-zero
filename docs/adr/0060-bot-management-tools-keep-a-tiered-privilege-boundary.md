# Bot management tools keep a tiered privilege boundary

An Operator manages Bots in the settings screens. To list the Bots, read one Bot, create a Bot for
a workflow, or tune an instruction, a person must leave the conversation and fill in forms. The
Default Bot is the one Bot a person talks to before any setup, so it is the natural place to ask
the Assistant for these changes.

A Bot holds secrets: environment variables, private MCP servers with request headers, and a sandbox
configuration. A Bot also decides which tool groups its sessions get. If every Bot could change
Bots, a prompt, a sandboxed Bot, or a Subagent could raise its own authority, read a credential, or
spread management across Bots.

## Decision

- **One built-in tool group holds the tools.** The `bots` group sits after `subagent` in the
  shared tool group list. It holds four direct tools: `list-bots` and `get-bot` read, `create-bot`
  and `update-bot` write.
- **The Default Bot starts with the group on.** The built-in Default Bot is seeded with
  `toolGroups.bots = true`. Every custom Bot starts with `false`, and only the Operator can turn
  the group on in the Bot settings. The minimal Bot creation dialog stays compact, so the group
  starts off there too.
- **The database keeps its shape.** Only the TypeScript JSON column type gains an optional `bots`
  key. The SQL column default literal stays the same, and every insert writes explicit Tool groups.
  A row written before this change has six keys: it reads as `bots: true` for the Default Bot and
  `false` for a custom Bot.
- **The privilege boundary is tiered.** `name`, `description`, `instructions`, `defaultModel`,
  `defaultEffort`, `defaultProjectId`, `defaultApprovalPolicy`, `includeGlobalContext`, Tool
  groups, skills, the global MCP selection, the Delegation policy, and the compaction override are
  writable. `env`, `sandbox`, private `mcp.servers`, `workspaceDir`, and `avatarPath` are read-only.
  The Bot settings screen stays the only writer of those fields.
- **Every read is redacted.** A Bot detail shows `envKeys` instead of `env`, and each private MCP
  server shows `envKeys` for stdio or `headerKeys` for http and sse. It also shows the sandbox
  adapter and image, which no tool call can write. `list-bots` with `includeOptions: true` returns
  Projects, active Models, global skills, and global MCP servers, and no credential.
- **A write cannot raise authority.** `create-bot` always writes `toolGroups.bots = false`, and its
  input does not accept the group. `update-bot` refuses a change from `false` to `true`. The HTTP
  Bot API keeps its own contract: a caller may create a Bot with any Tool groups, and only the four
  tools force the group off. A requested `defaultApprovalPolicy` that is
  looser than the session's policy is refused with a sentence, not silently lowered. A Bot never
  delegates to itself.
- **Every reference is checked before the write.** `defaultProjectId`, `defaultModel`, global
  skills, global MCP server ids, and Delegation bot ids are checked against the live store. A bad
  reference fails with a sentence that names `list-bots({ includeOptions: true })`. The Delegation
  targets are the same active Bots the settings screen offers, and never the Bot itself.
- **Subagents never get the tools.** The assembly forces `toolGroups.bots = false` for a Subagent,
  the Subagent host provides no port, and the four names are in the forbidden Subagent tool set.
- **A change applies on the next Run.** ADR 0032 stays in force: a Bot capability change reaches
  a Run that starts after it, not the Run that makes it.
- **Clients refresh without a reload.** The Bot service broadcasts `bots.changed` on the
  application channel after a create, update, or delete. The page listens on the channel directly
  and invalidates the Bot list, the Delegation candidates, and the open Bot settings.
- **The host owns the rules.** `packages/agent` gains a `BotToolsPort` on `SessionHostConfig` and a
  `BotsToolsExtension`. The server adapter behind the port is the only seam that validates a
  reference, redacts a secret, and clamps a policy.

## Considered options

- **Give every Bot the group by default.** It makes the tools useful at once, and it also gives
  every prompt and every Delegated Bot a way to change Bots. The Operator loses the single grant.
- **A delete tool.** Deleting a Bot also deletes its sessions and its files. A conversation is a
  poor place to confirm that, so the tools stop at create, read, and update.
- **A separate `bot-options` tool.** It adds a tool to every prompt. `includeOptions: true` on
  `list-bots` answers the same question in a call the model already makes.
- **A SQLite table recreation for the new key.** The column is JSON. A table recreation costs a
  migration and a window for data loss, and a reader can fill the missing key from `isDefault`.
- **Let a tool turn the group on for another Bot.** It is one sentence for the model, and it spreads
  management authority from one Bot to the next.
- **Let a tool write the environment and private MCP servers.** The values are the secrets. A
  transcript and an upstream provider would receive them.
- **A second HTTP route for the tools.** The tools live in the Agent loop. A route would duplicate
  the model-facing contract that the tool schemas already state.

## Consequences

- The Default Bot can manage Bots out of the box. Every other Bot needs one switch in its settings.
- A `readonly` session can inspect Bots and cannot create or change one, because the Approval
  Classes are `read` and `mutate`.
- The schema of a Bot detail in a tool result is not the Bot detail of the API: it has no secret
  values and no avatar. A reader that needs those fields uses the settings screen.
- The Bot service now also writes a channel frame. A multi-client setup sees a Bot change made in
  another window, and the desktop outbox client ignores the unknown message type.
- A Bot change made by a tool, by the settings screen, or by another client reaches the UI the same
  way.
