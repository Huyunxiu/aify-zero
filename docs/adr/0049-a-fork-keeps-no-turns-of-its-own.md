# A fork keeps no turns of its own

A fork copied the branch it came from: the session row, every turn, and every event on the
branch. A branch of N turns with S steps a turn wrote `1 + N·(3+S)` rows. The database grew
with the number of forks times the length of the session. The copy also carried a rule that
every write had to respect: two sessions could hold the same turn id, and a row still
belonged to one session.

A fork now writes one session row and no turn. It records the session it came from and the
turn it starts at. That turn stays in the session that owns it, and a branch read follows
the pointer into the session of each turn. The row of a source session is read with no
deleted filter, so a fork stays readable after the source is deleted: a delete removes the
inbox items, the timers and the outbox items, and it keeps the turns.

A fork point must be an answer that has ended. A turn that is still moving would move the
history with it. For the same reason, a run now continues only the turn it holds at the
head of the branch: a turn that ended is never written again.

## Considered Options

- **Copy the branch** (the old shape): a fork is a snapshot with no shared state. It costs
  the rows, and it still cannot answer for work that the source started and did not report.
- **Share the event log and copy the turn rows**: the events are append-only, so they are
  safe to share. It needs a second coordinate on every turn, because a turn row is rewritten
  while its run is live.
- **Share the records and version the turn rows**: a turn keeps one row per change, and a
  read picks the version at the fork. It is safe even when a turn is rewritten, and it costs
  a new key on the hottest table.

## Consequences

- A fork costs one row, and the cost does not grow with the session.
- The turns of the source after the fork point never enter the fork.
- A compaction in the source reaches the fork through the read, so a fork of a long session
  does not replay the history that the source had already compacted.
- A fork of a fork is a chain of pointers, and a read walks each link.
- A fork point must not cut a started unit whose report has not arrived. The report goes to
  the session that started the unit, so a branch that ends before it keeps a promise it
  cannot keep. A notice turn carries the key of the inbox item it came from, and that key
  names the unit; a start names the same unit in its tool result.
- A run that ends while it still holds a call the user answered, which never ran, keeps the
  turn in `wait_review`, and startup recovery continues it. Recovery keeps the turn at
  `wait_review` instead of settling it as `error`; boot then finds a session that holds an
  answer — the row says `wait_review` or `error`, and the head turn still holds the answered
  call — and starts the run that resumes it. An answer the person refused is not held: the
  refusal is the whole decision, and the turn ends as it would have.
