# Background activity control and live stream

One session can run or hold three kinds of `Background Activity` outside a single request:
`Subagent` rows (stored in `session`), in-memory `Job` entries (managed by `JobRegistry`), and
pending `Timer` rows (stored in `timer`). Previously, only the model loop could list or stop them.
A person reading the session panel needs one view to list all three, receive live updates when a
parent session is idle, stream live output from a `Job`, and stop, kill, or cancel individual units
by hand.

## Decision

- **Push lightweight activity snapshots as transient events on the `Session Event Stream`.** A new
  `activity` event carries a single upserted or removed snapshot (`subagent`, `job`, or `timer`)
  to subscribers that are online now, even when the main session holds no live `Run`. The channel
  does not store `activity` events in `Session Event Log` or in the in-memory `Run` replay
  buffer; a client that connects or reconnects reconciles state by calling the aggregate read
  endpoint `GET /sessions/{sessionId}/activities`. High-volume `Job` output never enters the main
  `Session Event Stream`.
- **Keep human stop, kill, and cancel silent.** When a person stops a running `Subagent`, kills a
  running `Job`, or cancels a `Timer`, the unit settles or is deleted without writing a
  `Completion Notice` into the owner session's inbox and without waking an idle owner session.
  (Previously, `JobRegistry.kill` suppressed notices only for model-initiated kills and still
  delivered notices when killed by a person.)
- **Serve raw `Job` output to readers over a `readAt` SSE stream without touching the model cursor.**
  `GET /sessions/{sessionId}/jobs/{jobId}/output` streams chronological `stdout`, `stderr`, and
  `log` chunks starting from `fromByte` using `readAt`, sends `status` updates, and closes with a
  terminal `done` event carrying any structured `result`. What the model saw stays recorded inside
  the turn's step chain; watching a live `Job` never consumes bytes for the model.
- **Keep `Job` records in `JobRegistry` for v1 with a persistence-ready wire shape.** `Subagent` and
  `Timer` read directly from their SQLite tables (`parentSessionId` / `sessionId`, isolated from
  source sessions across `Fork`). `Job` reads from `JobRegistry` under one stable summary shape so
  a future `job` ledger table can merge persisted records after restart without breaking callers.

## Considered Options

- **Persist a `job` ledger table in SQLite right away.** Deferred. Adding a table, restart
  cleanup, and spill-log reader increases schema and storage surface before the panel UI ships,
  while the shared wire summary leaves a zero-break upgrade path.
- **Wake the parent assistant with a notice after a human stops a `Subagent` or kills a `Job`.**
  Rejected. Stopping background work by hand is an interrupt by the user; waking the assistant
  unexpectedly creates unwanted model turns and token spend.
- **Multiplex `Job` terminal output chunks into `Session Event Stream` or show model-trimmed
  output.** Rejected. Raw command logs would flood the session transcript stream, and reading
  through the model cursor would consume unread bytes needed by the model loop.

## Consequences

- Clients open one aggregate read for the full panel (`GET /sessions/{sessionId}/activities`,
  returning all subagents without pagination for now) and stay current over the existing session
  SSE connection even while the parent session is idle.
- Killing a `Job` from the UI (`killOrigin = "human"`) no longer delivers a `Completion Notice`;
  the model still observes `status: "killed"` (`detail: "stopped by user"`) on later `job-list`
  or `job-output` calls.
- Because `Job` state lives in `JobRegistry` in v1, a server restart clears active and finished
  `Job` entries from the background activity list until a future `job` table is added.
