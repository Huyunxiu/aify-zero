# A session starts a custom Bot as a Delegated Bot, under its own safety floors

A custom Bot holds instructions, a default model and effort, skills, MCP servers, tool groups,
environment variables, and a Bot Workspace. Inside a session, the Assistant could only use the
three built-in Subagent types (`general`, `explore`, `plan`). Those types share the parent's tools
and sandbox, and they do not follow the parent Bot's instructions. A specialist Bot could not do
delegated work at all.

The Subagent system already owns the hard parts: one child session per tool call, a per-parent
lock, a concurrency cap, a wall-clock limit, crash recovery, an inbox, and a Completion Notice. The
new feature reuses all of it.

## Decision

- **One delegation surface.** `create-subagent` takes `subagent_type` or `bot_id`, and never both.
  The other three tools (`list-agents`, `send-message`, `stop-agent`) do not change. A Bot named
  `plan` can never collide with the built-in `plan`.
- **The parent Bot keeps the child.** The child session's `bot_id` stays the parent session's Bot
  (ADR 0032), and a new nullable `delegate_bot_id` column names the target Bot. A finished
  transcript keeps its rows when the target Bot is deleted, so a Bot cleanup leaves no hole in
  another Bot's history.
- **A policy, not an assumption.** Each Bot holds a Bot Delegation policy (`none`, `all`, or
  `selected` ids). It defaults to `none`, and it never names the Bot itself. Only a Bot on that
  list enters the parent's Subagent catalog and passes the `create-subagent` check.
- **Full target-Bot assembly.** A Delegated Bot runs through the same composition root as a main
  session, in the `subagent` role: the target's instructions, default model and effort (falling
  back to the parent's model), skills, MCP servers, tool groups, environment, compaction overrides,
  and Bot Workspace. Built-in Subagents stay on the light path, and now also read the parent Bot's
  instructions after their own preamble.
- **Safety floors that only tighten.**
  - The Approval Policy is the stricter of the parent's and the target's
    (`readonly > edit > unrestricted`).
  - The sandbox adapter is the stricter of the two levels
    (`apple-container > isolated > host`), and it keeps the target's container image and
    `isolateHome` setting.
  - An `ask` decision becomes a refusal, because no person answers for a background child.
  - A child cannot delegate again, cannot use `questionnaire`, cannot name its own session, and
    registers no timers: the runner never starts a child session from the inbox, so a timer would
    fire into a session that cannot run.
- **Directories follow the task, not the helper.** With an attached Project, the parent's Project
  is the primary directory and the target's Bot Workspace is mounted. Without one, the target's own
  default Project or Bot Workspace resolves the working directory.
- **Two-way by turn.** `send-message` steers a running child, or wakes a settled one with its whole
  transcript. A child that needs a decision returns a short question as its final report and
  settles; the parent answers later. No child holds a concurrency slot while it waits.
- **Delegated rows stay out of the sidebar.** The main list still reads `kind = "main"` only. The
  parent session's cards, dock, Activity View, and Subagent View show the target Bot's avatar and
  name.
- **Deleting a Bot stops on live work.** `BOT_BUSY` returns while any non-deleted session runs it as
  a Delegated Bot. Only the sessions it owns are soft-deleted; the child rows of other Bots stay.
  A later `send-message` to a deleted or revoked Delegated Bot fails with a clear error.

## Considered options

- **A separate cross-Bot orchestration toolset.** It would duplicate the lock, the cap, the
  timeout, the inbox, and the notice with a second code path that drifts.
- **A general-purpose `agent` Subagent type with a Bot parameter.** A Bot named `agent` would then
  be ambiguous, and the read-only built-in types would lose their tool allow-lists.
- **Reusing the parent's sandbox for the child.** The target Bot's environment variables and
  Workspace would then apply to the parent's files, and the two Bots would share one isolation
  boundary.
- **Keeping `bot_id` as the target Bot.** ADR 0032 assigns each session to the Bot that owns it;
  moving the owner would hand another Bot the parent's sidebar rows.
- **Surface `wait_review` from a child into the parent.** This is a later feature. For now a child
  folds `ask` into a refusal and reports the limit.

## Consequences

- A Bot with `delegation.mode = "none"` (every new and upgraded Bot) behaves exactly as before.
- The catalog grows with the allowed Bots, so a Bot with `all` pays prompt tokens for every other
  Bot. That is why the default is `none`.
- A Delegated Bot run costs one sandbox acquisition per child session, keyed by the child id.
  Deleting the parent session releases every id in the subtree, so no handle leaks.
- `resolveSubagentHost` is an optional runner seam. A host that does not supply it starts built-in
  Subagents only, and a Delegated Bot reports that it is unavailable.
- The same seam is where a future isolated working copy (`git worktree`) per child can plug in.
