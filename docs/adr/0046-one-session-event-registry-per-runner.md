# One Session Event Registry per Runner

Two registries held the event path of a run. `StreamEventRegistry` indexed live runs by
stream id, scanned the index linearly to find a session's run, buffered each run's events,
fanned them out to per-run readers, and exported the process singleton `STREAM_REGISTRY`.
`SessionEventRegistry` held one channel per session, numbered the events, replayed the live
run for a reconnecting reader, and exported the process singleton `SESSION_EVENTS`. The two
buffers cleared on the same `turn.start` and served the same replay rule. The per-run
`readable()` interface had no production caller: only its own tests used it. `AgentRunner`
already made both registries per instance (ADR 0013), but `createSessionAgent` fell back to
`STREAM_REGISTRY` when a caller gave no subagent factory, so the globals still had a second
owner.

This decision merges the two registries into one `SessionEventRegistry` in
`packages/agent/src/session-events.ts`:

- One `Map<sessionId, RunHandle>` is the run index. `run(sessionId)` is O(1), and the
  stream id stays on the handle for the protocol.
- `registerRun` starts the run on the channel and drains the stream. `finishRun` releases
  the agent and drops the run from the index. `reportFailure` records a run that failed
  before a stream existed. `subscribe` and `forget` keep their meaning.
- The session channel owns the only event buffer. The per-run buffer, the per-run
  subscriber set, and `readable()` are deleted.
- The channel's `run.end` remains the stream's boundary: the drain loop emits it when the
  source closes. `finishRun` never emits it, and it is safe to call twice.
- `AgentRunner` owns the one registry. `createSessionAgent` no longer falls back to a
  process global: when the subagent tool group is enabled, the caller must pass
  `subagentFactory`. `AgentRunner` does; a standalone caller uses `createSubagentFactory`
  with its own registry.

## Considered Options

- **Keep both registries and delete only `readable()`**: the smaller diff, but the session
  channel already keeps the buffer and the replay rule, so the per-run copy would stay a
  second authority for the same facts.
- **Merge the buffers but keep the two classes**: removes the duplicate buffer, yet leaves
  two names and two indexes for one concept, and keeps the linear scan.
- **Keep the process globals for the standalone factory fallback**: no assembly change for
  direct `createSessionAgent` callers, but every new runner would share one event sequence
  and one run index, so two runners in one process would corrupt each other.
- **Key the merged registry by stream id**: no supersede edge, but every lookup a client
  drives starts with a session id and would scan, which is the cost this change removes.
- **One session-keyed registry with a run handle (selected)**: one buffer, one index, one
  owner per runner, and a test surface that is the same interface callers use.

## Consequences

- A session's event path has one buffer and one subscriber set. A late reader still gets
  the live run from its `run.start`; a settled run is still replayed only from the
  transcript.
- `AgentRunner` and `SubagentSupervisor` find a live run in constant time.
- The channel identifies the run it is showing by an internal token, not the run id. A
  child session uses its session id as its run id, so two child runs in a row share one;
  the token stops a late end from the older run from closing the newer one.
- `finishRun` is idempotent. The runner's `onFinish` waits for the run handle, so the agent
  is released even when the producer settles before `agent.stream` resolves; the drain
  loop repeats the call as a fallback. A run that replaces a live one is aborted, so a
  source that never closes cannot keep its agent alive.
- `packages/agent` exports `SessionEventRegistry` and the `RunHandle` type. It no longer
  exports `StreamEventRegistry`, `StreamEventEntry`, `STREAM_REGISTRY`, or
  `SESSION_EVENTS`, and `stream-registry.ts` is deleted.
- `createSessionAgent` fails at assembly when the subagent tool group is enabled and no
  `subagentFactory` is given. Callers that do not use subagents disable the group.
- The runner and supervisor tests cross `SessionEventRegistry`; the old per-run `readable`
  tests are gone, and replay, buffer reset, multi-reader, supersede, and late-registration
  cases now run through `subscribe` and `AgentRunner`.
