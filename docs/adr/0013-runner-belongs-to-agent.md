# The Runner Belongs to the Agent Package

Session progression previously lived in `packages/server`: `SessionLifecycle` started turns,
resumed tool approvals, stopped runs, compacted history, and forked sessions; `SessionRunner`
claimed inbox items, paused, and woke sessions; and `serve.ts` ran startup recovery.
`packages/agent` held only a single-run loop. As a result, callers that wanted to embed the
agent had to rewrite those three layers, while the server reached deep into agent internals
(`AgentSession`, `STREAM_REGISTRY`, `AgentInbox`, and recovery).

This decision moves session progression into `packages/agent` behind one entry point:
`AgentRunner`. It owns the inbox loop, pause and wake control, startup recovery, session
operations (`createSession`, `resume`, `stop`, `compact`, `fork`, `delete`), and the
per-instance `SubagentSupervisor`.

Originally `SessionLifecycle` remained an internal helper inside the runner and the host
passed a `buildAgent` factory, which forced `AgentRunner` to pass seven runtime-owned objects
(`store`, `streams` via `subagentFactory`, `notices`, `jobs`, `steering`, `session`, and
`approvalPolicy`) out to the host only to receive them back in `createSessionAgent`. The
follow-up deepening (AIFY0-149) merges `SessionLifecycle` directly into `AgentRunner`, deletes
the dead `SessionLifecycle.create()` path, and inverts the host seam: the host now provides
`resolveHost` returning only host-owned `SessionHostConfig` facts, while `AgentRunner` keeps
all runtime internals inside `packages/agent` and calls `createSessionAgent` itself.

## Considered Options

- **Keep progression in the server with a public entry point**: smallest change, but the
  server keeps agent domain logic and SDK callers still have to reimplement session progression.
- **Split into `AgentRunner` + `AgentSessions`**: the runner handles only when to run, and
  `AgentSessions` handles `create` / `fork` / `compact`. Cleaner names, at the cost of two
  public entry points that callers and server routes must coordinate.
- **One `AgentRunner` (selected)**: `AgentRunner` owns both the inbox loop and the session
  operations behind one entry point, deepening the module and expanding the meaning of Runner
  to own session progression and the run lock.

## Consequences

- The server never starts a run directly. HTTP routes only write to the inbox, wake the
  runner, or call `resume` / `stop` / `compact` / `fork` / `delete` on `AgentRunner`. The
  server supplies `resolveHost` (`resolveSessionHost`) returning host facts rather than
  constructing an `Agent`.
- `AgentRunner` is an instance, not a process singleton. Each instance holds its own
  `SessionEventRegistry` and `SubagentSupervisor`; one session must route to one runner
  instance so locks do not split. **This sentence is superseded by ADR 0046**: the two
  registries are now one.
- Startup recovery runs inside `AgentRunner.start()`. It never rejects: failures land in the
  startup report and logs so the next startup can try again.
- Runtime tests live in `packages/agent/tests/runtime/runner.test.ts` and
  `packages/agent/tests/runtime/public-api.test.ts` and cross `AgentRunner` directly instead
  of testing a private `SessionLifecycle` seam. The server keeps HTTP, store adapter, and host
  resolution tests.
- The glossary entries for `Runner` (`运行器`) and `Paused` (`暂停`) live in
  `packages/agent/GLOSSARY.md`.
- The runner remains single-process: inbox wakeups and pause state stay in memory, and
  cross-process mutual exclusion is outside the scope of this decision.
- `fork` does not start a run, yet stays on `AgentRunner` as the trade-off for keeping a
  single entry point.
