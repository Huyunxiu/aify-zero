# Transcript Recall indexes settled turns, and consolidation runs off the sidebar

A Memory Note stays short because the Assistant can look up the details when it needs them.
Transcript Recall searches the Bot's earlier main sessions and reads a bounded page of one session.
The index is SQLite FTS5 with the `trigram` tokenizer: it matches Chinese and English substrings,
and it adds no tokenizer dependency or extension.

The index is derived, never authoritative. The Session Event Log is the source of truth, so a lost
row is rebuilt from the log, and a session that predates the feature is indexed at startup.

Memory Consolidation is the offline pass that keeps the files correct. It reads the main sessions
that changed since the last successful pass, checks the notes against them, merges duplicates,
removes stale items, and trims the index. It mounts only the Bot Memory extension, so it cannot run
a command, reach the web, change a workspace file, or start a subagent. It runs with no row in the
session list.

## Considered Options

- **Index every turn, including tool output.** Search would match a command's output and a
  screenshot's bytes. Both are large and repeatable, and neither is a decision the Operator made.
- **Index at read time.** The search would rebuild the transcript of every candidate session on
  every query.
- **Search the raw event log with `LIKE`.** It needs no new table and scans every session, and it
  cannot rank or page by the best match.
- **FTS5 with trigram, indexed when a turn settles (chosen).** One write per settled turn, one
  derived table, and both languages work.
- **Let consolidation run as a normal session.** It would appear in the sidebar, and the Operator
  would have to find and stop it like a conversation.
- **Run consolidation whenever a session ends.** It spends tokens without a request and races the
  next session.

## Consequences

- A turn is indexed when it settles `done`, inside the write that settles it. Only `main` sessions
  are indexed. A subagent, a side session, and a soft-deleted session are never recallable.
- The words live in `transcript_turn`, an ordinary table that holds every field a query filters on.
  `transcript_fts` is a virtual table over it with external content, so the index holds the trigram
  entries and the ordinary table holds the text once. A read, a delete, and the fork de-duplication
  each use an index; a full scan stays the exception. Indexing one turn twice replaces its row.
- One turn contributes at most `TRANSCRIPT_INDEX_MAX_CHARS` characters: the head and the tail, with
  the middle left in the Session Event Log. The trigram index is about three times its text, so a
  pasted log must not enter it at full size.
- A query joins `session` and filters by `bot_id`, `kind = 'main'`, `deleted_at IS NULL`, and the
  session that asks. A date range and an attached Project narrow it further.
- A query whose words are shorter than three characters cannot use the trigram index. It scans the
  Bot's rows instead; that is the cost of substring search without a tokenizer.
- The reported total counts at most 200 hits, because a full count costs one lookup per matching
  row. A total of 200 means at least 200.
- A fork copies an ancestor turn and its id. The query keeps one row per turn id, from the earliest
  session, so a fork does not report the same words twice.
- A deleted session drops its rows with the delete, so a soft delete does not leave words that no
  query may read.
- Startup backfills a main session that holds no index row by rebuilding its turns from the event
  log. A session that already has rows is left alone, so a restart is cheap.
- A pass that stopped halfway leaves a session with some rows. The normal startup path skips that
  session; `backfillTranscriptIndex({ force: true })` drops its rows and rebuilds them from the
  log. The forced call is the maintenance seam for a recovery, and nothing schedules it.
- A pass refuses to start while the Bot has a running or awaiting-approval session, and one Bot has
  at most one pass at a time. The two writers cannot edit the memory at the same time.
- The pass records `watermark_before` (the newest `done` pass) and `cutoff` before it reads. It
  writes `watermark_after` only when it ends `done`: the activity time of the last Session its
  manifest held, so a backlog past the 200-session manifest is read by the next pass instead of
  being skipped. A pass with nothing to read advances it to `cutoff`.
- A memory read stops at `MEMORY_READ_MAX_BYTES`, so one long line cannot put a whole note into
  a tool result. A failure or a cancellation records
  `failed` with the reason and keeps the old watermark, so the next pass reads those sessions again.
- File hashes before and after the pass give `changed_files`. The row also keeps the summary and the
  token usage, so the Operator can see what the pass did and what it cost.
- The `trigger` column accepts `auto` today, and nothing writes it. A scheduled Dreaming loop in v2
  adds a caller, not a new pass.
