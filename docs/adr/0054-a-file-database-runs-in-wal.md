# A file database runs in WAL and lets a read through

The database ran in the rollback journal, and `serializeClient` put every statement through one
first-in-first-out queue. The queue was there for a reason: libsql gives a transaction its own
connection and opens another one for the statements that follow, and two writers on one file get
`SQLITE_BUSY` at once, because a local database starts with `busy_timeout` at zero.

That queue kept the writers apart. It also held every read. A turn that streams writes its steps
inside a transaction, so each UI poll and each credential check waited for that transaction to
finish. The database is small and one process owns it, so the cost was never the query. It was the
queue.

## Decision

- **A file database runs in WAL.** `migrateDb` runs `PRAGMA journal_mode = WAL` before it applies
  any migration, because it is the one step that every process runs against a database before any
  query. The mode lives in the file header, so later opens keep it. An in-memory database answers
  `memory` and needs nothing.
- **The queue holds writers only.** A statement that starts with `select` runs at once; every other
  statement waits its turn. A read on the second connection sees the last commit and never blocks.
  The prefix test errs toward the queue: a read that it misses only waits, and a write that it let
  through by mistake would fail.
- **Only a file database lets reads through.** A second connection to `:memory:` is a different,
  empty database, so `createDb` turns `concurrentReads` off for it.
- **No `synchronous`, no `busy_timeout`.** Both belong to a connection, and libsql opens a new
  connection after each transaction. A value set once would stop applying without a sign. The queue
  prevents a second writer, so there is nothing for a busy handler to wait for.

## Considered options

- **Keep the queue and put a cache in front of it.** A cache hides the wait and keeps the coupling.
  The first read after a write still waits, and every write must invalidate what the cache holds.
- **Lower `synchronous` to `NORMAL` together with WAL.** One disk flush per commit in place of two is
  a real gain, but the setting belongs to a connection, and libsql replaces the connection after each
  transaction. The value would apply to some statements and not to others, and nothing would report
  the difference.
- **Set `busy_timeout` and let writers skip the queue too.** A second writer would then wait inside
  SQLite instead of in the queue. It would not wait: the connection that a transaction leaves behind
  takes its pragmas from the defaults, so it has no busy handler.
- **Keep the current design.** It changes nothing, and a read that polls during a streaming turn
  waits for the whole transaction. That wait is the cost this decision removes.

## Consequences

- The data directory gains `<name>.db-wal` and `<name>.db-shm`. A copy of the `.db` file alone is no
  longer a backup. Use `VACUUM INTO` when a copy is needed.
- WAL does not work on a network share. The data directory is local. A file that SQLite cannot put in
  WAL stops the process with an error, because reads bypass the queue on the promise that WAL is on.
- One server process per file stays the rule. WAL supports two processes, but the queue no longer
  serializes them.
- A read during a transaction sees the state of the last commit. Code that reads its own uncommitted
  write must read through the transaction handle.
