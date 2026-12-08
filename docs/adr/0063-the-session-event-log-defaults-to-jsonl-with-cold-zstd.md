# The Session Event Log defaults to one JSONL file per session, and an idle log becomes zstd

The Session Event Log lived in one SQLite table, `session_event`. Every fact of every
session went into one file. A long session with large tool outputs made that file grow.
A person could not inspect one session's history with standard tools, and could not move
or archive it alone.

A file per session gives isolation and inspection. Plain JSONL grows on disk, so an idle
log must become smaller. This ADR records one storage port with two equal backends, the
JSONL backend as the default, and cold compression with the zstd codec that Node.js holds.

This ADR revises one part of ADR 0048: the rejection of a JSONL ledger. The other
invariants of ADR 0048 stay in force.

## Decision

- **One port, two adapters.** `SessionEventLog` holds the append path and every read that
  a store unit needs. `SqliteEventLog` keeps the `session_event` table with no schema
  change. `JsonlEventLog` writes one file per session. Both adapters pass one contract
  test suite, so a behavior cannot live in only one of them.
- **The default is JSONL; `AIFY_EVENT_STORE=sqlite` selects the table.** An unknown value
  stops the server at startup. A typo must not write the record to the wrong place.
- **One session holds one event file, beside its other files.** The file is
  `sessions/<id>/events.jsonl` when it is hot, and `sessions/<id>/events.jsonl.zst` when
  it is cold. There is no segment file and no second copy.
- **A line holds only the fields that have a value.**
  `{"seq":1,"type":"turn.begin","v":1,"at":1733673600000,"turnId":"…","runId":"…","payload":{…}}`.
  A reader supplies `sessionId` from the owning session, and sets `id = seq`.
- **`seq` is per session and monotonic.** An in-process lock serializes the writes of one
  session. The lock is reentrant in one async context, so a store write and the append it
  makes cannot deadlock.
- **The facts land before the rows that they imply.** A standard write appends the facts,
  then writes the `turn` row, the Turn Summary, and `activeHeadId` in one SQLite
  transaction. An inbox claim is the one exception: it deletes the inbox rows first, and
  writes the facts only for the rows that it claimed. A canceled or claimed item never
  produces a fact.
- **The index is in memory and holds no body.** One entry per line keeps `seq`, `type`,
  `turnId`, `stepId`, `stepSeq`, `runId`, the byte range, and whether the line is a
  compaction. The index is built on the first read of a session and extended on every
  append. A targeted step read and a step page read by byte range, so they do not scan a
  long file. The index is bounded by an LRU, and it is not persisted.
- **A hot file recovers a torn or unreadable last line.** The write path ends every line
  with a newline and does not call `fsync` per fact. A process that stops halfway leaves a
  last line with no newline, or a last line that does not parse. The first scan truncates
  that tail and logs a warning. A line in the middle that does not parse is corruption and
  throws: a silent drop would lose history.
- **An idle log becomes cold with zstd.** The pass runs at startup and then hourly, and
  `compressIdleEventLogs({ now })` runs it on demand for a test. A session is eligible
  when it has no active stream, its hot file is at least 64 KB, and the file has been idle
  for `AIFY_EVENT_COMPRESS_IDLE_DAYS` days (default 7, and `0` disables the pass). The
  codec is `node:zlib` at level 3, so there is no third-party native dependency.
- **A transition is atomic.** Seal and unseal write a `.tmp` file, `fsync` it, rename it,
  and then unlink the old file. A read of a cold file decompresses in memory and never
  writes to disk. Only an append unseals.
- **A hot file wins a crashed transition.** When both files exist, the hot file is
  authoritative. The first scan removes the redundant cold file and every leftover
  `.tmp` file.
- **Startup reconciles the rows before it settles interrupted runs.** For every session
  with an active stream marker, the runtime rebuilds the turns from the record, writes the
  rows that lag, and moves the head to the newest turn. The runner then settles the
  interrupted run. The invariant `turn ≡ reduce(Session Event Log)` holds again before
  recovery reads a row.
- **A legacy table session needs no migration.** The JSONL backend reads no table row, and
  it writes no table row. A person who wants the old sessions reads them with
  `AIFY_EVENT_STORE=sqlite`. No code writes both.

## Considered Options

- **Keep the table only.** Rejected. It couples the append-only record to one growing
  database file, and it prevents per-session inspection and archival.
- **Keep the JSONL ledger of AIFY0-146, one file per session.** This is the choice now.
  ADR 0048 rejected it because a file cannot join the `turn` row write in one transaction.
  That reason no longer applies: the row is a read model, and startup rebuilds a lagging
  row from the record. The unique index that made a second writer fail is now the
  per-session lock.
- **Double-write both backends during a transition.** Rejected. It keeps two truths, and
  the ticket accepts no migration.
- **Compress the SQLite file.** Rejected. It shrinks every session and every table, and it
  keeps the isolation problem.
- **Segment a session into many files.** Rejected. One session holds one file, so a reader
  opens one path and a person inspects one file.
- **Persist a byte-offset index or an offset table.** Rejected for now. The in-memory index
  is built once per session and extended on append. A measured cold-open latency is the
  condition to persist it.
- **`fsync` every fact.** Rejected. It adds a disk wait to every step of a live turn. A
  torn last line is recoverable, and the truncation rule covers it.
- **gzip or brotli instead of zstd.** Rejected. Both are older and slower on the same
  ratio for text, and zstd is built into Node.js.

## Consequences

- A new installation writes `events.jsonl` under each session directory. Standard tools
  read it, and one file moves or archives alone.
- Both backends hold the same behavior, because one suite proves it in both. `SQLiteStore`
  still accepts a bare database handle and uses the table adapter, so a unit test keeps
  its shape.
- A write is two phases, not one transaction. A crash between them leaves facts without
  their rows. Startup reconciliation repairs that for a session that marked itself
  running. A crash in the short window before that marker leaves facts without rows; the
  record still holds them, and a later write of that turn writes its row again.
- An inbox claim commits before its facts. A crash in that window loses the claimed item.
  The alternative is an orphan fact, which the reduce cannot attach to a turn.
- A session that runs is never sealed. A resumed old session unseals first, so its history
  continues in one file with one `seq` series.
- A soft-deleted session keeps its directory and its file, so a fork that reads it still
  gets the history. The idle pass still compresses such a session.
- A session's first read of a hot file scans it once. The index is held in memory with an
  LRU bound, and it is rebuilt after a restart. The cost is one scan per session per
  process.
- A read takes the per-session lock. A long cold read therefore delays a write to that
  same session; other sessions are not affected.
- The record grows with conversation text, reasoning, and tool bodies, and zstd removes
  most of it on a cold session. A Step Request body, an Attachment, and a spilled shell
  output were already separate files, so the zstd ratio stays high.
- The storage layer needs Node.js `>=22.15.0` for the built-in zstd codec.
- A legacy table session reads as an empty transcript under the default backend. A person
  selects `AIFY_EVENT_STORE=sqlite` to read it. No automatic migration runs, and no code
  reads both backends at once.
