# An assembly outlives its run through holds

The extensions of a session were mounted at the start of one `Run` and torn down when that run
ended. A `Subagent`, a `Job`, a `Timer`, and extension work such as title generation outlive one
run, so the teardown caused four failures:

1. A live `Subagent` that called `search-tools` after its parent run ended found an empty `Tool
Catalog` and lost the `catalogUnavailable` diagnostic, because the parent's tool, exposure,
   and capability maps were cleared in place.
2. A queued subagent continuation started from the disposed parent `Agent`, so it ran with no
   tools, no `Instructions Section`, and no compaction strategy.
3. `McpExtension` released its `McpLease` holds at the end of the parent run while children still
   used the tools. Reference counts reached zero too early: a retired connection closed in the
   middle of a child run, and a healthy one closed on idle timeout during a long child run.
4. `TitleExtension` started work that nothing tracked. When the main turn finished first, the
   run stream closed, the extension disposed its listeners, and the database write raced with
   session deletion or process shutdown. Two steps in one millisecond with the same request body
   also collided on one temporary file.

`AgentRunner.shutdown()` waited only on the main inbox loops. In-flight subagents, `resume()`
runs, `compact()` runs, and extension work were not awaited. Manual `compact()` also mounted
every tool, MCP, skill, and context extension.

## Decision

- **One `Assembly Generation` owns one assembled `Agent`.** It starts with one primary hold,
  which the run owns, and it disposes its extensions only when it is retired and its hold count
  is zero. `Agent.retain()` takes a hold and returns an idempotent `Resource Lease`;
  `Agent.dispose()` retires the primary hold. `Agent` exposes `isRetired`, `isDisposed`, and
  `whenDisposed()`.
- **A configuration change builds the next generation at once.** A retired generation stays
  alive only while a subagent or an extension task holds it. An idle session releases with no
  delay. There is no idle TTL assembly cache: `McpManager` and `SandboxRegistry` remain the
  only warm caches for external connections and sandboxes.
- **A subagent holds its host generation and reads a snapshot.** The `SubagentHost` carries
  copied tools, exposure, routes, prompt sections, and a `catalogUnavailable` reader.
  `buildSubagent` rebinds `search-tools` to the child's own filtered catalog, so a restricted
  subagent cannot discover a tool outside its boundary. `SubagentSupervisor` retains a lease
  before a child run starts and releases it when the run settles.
- **A continuation assembles from the parent's latest configuration.** The supervisor asks the
  runner for a continuation host. The runner reads the parent session's latest payload,
  assembles a fresh generation with the child's frozen `Approval Policy` and subagent type,
  retains one hold, and retires the primary hold at once. A deleted parent session skips the
  continuation. A standalone supervisor without the resolver keeps its own hold on the live
  parent generation.
- **Extension work is a tracked `Extension Task`.** The runner keeps one `TaskTracker` per
  session and passes it into `Agent`; `Agent` binds it to its generation through
  `bindLease(() => this.retain())`. `TitleExtension` spawns its generation through
  `Capabilities.tasks`, links the run's abort signal, and checks the signal before and after
  the model call and before its writes. The main run ends with no added latency, and the task
  keeps its hooks and its model port until it settles. A delete or a shutdown aborts every
  task and awaits it. The capability is optional: a minimal test stub has no tracker, and the
  task still starts in the background with no scope to track it. Two steps with the same
  request body in the same millisecond must also stop colliding on one temporary file, so the
  atomic write appends a `randomUUID()` suffix.
- **A run controller separates "settle the record" from "tell the reader".** After the stream
  closes, a write still reaches the session assembler and `TranscriptJournal.noteStep`, so an
  in-flight `session.title` step settles in storage, but no event is enqueued to a closed
  stream.
- **Manual compaction is a compaction-only assembly.** Host resolution and
  `createSessionAgent` accept `purpose`, and `"compaction"` mounts only `CompactionExtension`
  plus the host extensions: no tool, MCP, skill, or context extension.
- **Shutdown drains everything.** `AgentRunner.shutdown()` stops wakeups, awaits the main
  loops, calls `SubagentSupervisor.stopAll()`, awaits `SessionEventRegistry.liveRuns()`, and
  cancels and awaits every session `TaskTracker` before the caller closes the MCP and sandbox
  subsystems.
- **Extension hooks stay scoped to the main session.** Subagents do not inherit main-session
  hooks; they keep inheriting only the composed `toolApprovalPattern`, with `ask` folded to
  `deny`.

## Considered Options

- **An idle TTL assembly cache.** Rejected. The heavy resources (MCP connections and sandboxes)
  are already cached by their process-level managers, and a cached assembly would serve stale
  skills and context files from disk. Eager release at zero holds is simpler and cannot be stale.
- **A subagent holding the parent `Agent` itself.** Rejected. The parent's tool map, exposure
  map, and capability map are mutable, and its extensions dispose. A snapshot is the only shape
  that stays correct, and rebinding `search-tools` keeps a restricted child inside its
  boundary.
- **Keeping the run's extensions alive after every run.** Rejected. An idle session would hold
  assembly memory and stale configuration, and the next run could not pick up a hot-reloaded
  server without a second path.
- **Awaiting title generation before the run ends.** Rejected. It adds the model latency to
  every first reply, and the title is metadata: it must not hold the reader.
- **One extension-task tracker per agent instead of per session.** Rejected. A task outlives its
  agent, and a delete or a shutdown must reach the whole session subtree with one call.
- **Resolving the continuation host inside the supervisor.** Rejected. Only the runner holds the
  host resolver and the session rows, and only it can build a generation from the latest
  configuration.

## Consequences

- An idle session holds zero assembly memory; a session with a busy child keeps the exact
  assembly the child started with.
- A hot-reload of MCP servers, skills, or project context applies to the next main run and to
  the next subagent continuation, without waiting for the child that still runs.
- A retired MCP connection closes when the last child releases its lease, not when the parent
  run ends, and an active connection is not evicted by the idle timeout while a child uses it.
- A stopped or deleted session writes no title and no step finish after the cancel.
- The `session.title` step settles even when its run already ended, so the stored transcript
  does not keep a permanently streaming step.
- Tests read these behaviours at three seams: `AgentRunner` with `SubagentSupervisor` and
  `SessionEventRegistry`; `createSessionAgent` with `McpManager`, `McpExtension`, and
  `buildSubagent`; and `Agent` with `TitleExtension` and the request store.
- `Extension` keeps its `init` / `dispose` shape, so an existing stateless extension needs no
  change.
