# Automatic Dreaming and Transcript Recall replace manual consolidation

Background **Dreaming** replaces manual-only consolidation (`ADR 0062`). **Dreaming** tracks a
per-session turn watermark (`dreamed_until_turn_seq`) and triggers automatically when a `Main
Session` is idle (`15` minutes with undreamed changes above a minimal delta gate), before
compaction (`pre_compact`), or manually from `/settings/memory`. It reads settled transcripts once
per batch against ground truth, writes across `operator`, `bot`, and `project` scopes, mounts
`CompactionExtension` alongside `MemoryExtension(mode: "write")`, and uses the optional
**Memory Model**.

**Transcript Recall** remains zero-dependency SQLite FTS5 (`trigram`) over `transcript_turn`, fixed
to index steering-split turns and promoted `Side Sessions`, enriched with concise tool-action
skeletons, and extended with cross-Bot `project` queries.

## Considered Options

- **Manual-only consolidation (dropped ADR 0062).** Requiring the Operator to trigger
  consolidation by hand left memory stale, missed pre-compaction context, and lacked compaction
  protection during large passes.
- **Vector database and embedding pipeline.** Semantic embeddings add external model setup and a
  second derived index to synchronize, while FTS5 trigram plus linked **Memory Notes** already cover
  bilingual substring recall and structured topic retrieval locally.

## Consequences

- `Fork` and promoted `Side Sessions` initialize `dreamed_until_turn_seq` to the fork point so
  inherited parent turns are never re-processed.
- `Automation Sessions`, unpromoted `Side Sessions`, `Subagents`, and `Delegated Bots` stay
  read-only and outside **Dreaming** and **Transcript Recall**.
- Every `Dreaming` run records its trigger, model, changed files, and token usage in
  `memory_dream_run` for transparent cost accounting.
