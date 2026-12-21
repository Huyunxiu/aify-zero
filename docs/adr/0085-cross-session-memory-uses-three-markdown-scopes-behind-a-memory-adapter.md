# Cross-session Memory uses three Markdown scopes behind a Memory Adapter

Cross-session **Memory** lives as Markdown files in three host-side **Memory Scopes** (`operator`,
`bot`, and `project`) outside every Sandbox mount set, while the existing single-session compaction
pipeline stays untouched. Each scope holds an optional `PINNED.md` (**Pinned Memory**), a compact
`MEMORY.md` (**Memory Index**), and linked topic **Memory Notes**, all mounted through one
swappable **Memory Adapter** interface (`MemoryAdapter`).

## Considered Options

- **Single-Bot Markdown files in Bot Home (dropped ADR 0060).** A Bot working across multiple
  projects mixed repository facts into its personal notes, and different Bots attached to the same
  Project could not share Project knowledge.
- **SQLite flat-fact tables.** Structured rows store short preferences well, but they cannot
  express linked design rationales, troubleshooting playbooks, or evolving topic wikis as cleanly as
  Markdown notes.
- **Replace in-session compaction with Mastra Observational Memory.** Running background
  observation mid-session adds high step-boundary complexity and extra background token spend on
  short coding sessions where the current compaction pipeline already preserves verbatim code and
  recovers from overflow.
- **Three Markdown scopes behind a Memory Adapter (chosen).** `operator` lives under
  `<dataDir>/memory/`, `bot` under `<dataDir>/bots/<botId>/memory/`, and `project` under
  `<dataDir>/projects/<projectId>/memory/`. Separating runtime state into SQLite and mounting
  through `MemoryAdapter` keeps the engine replaceable without touching core session orchestration.

## Consequences

- `ScopedMemoryStore` enforces path boundaries, atomic temporary-file renames, and per-scope
  serialized write queues, and it rejects any `Dreaming` write, edit, or delete targeting
  `PINNED.md`.
- Precedence when scopes disagree is `AGENTS.md / Bot instructions > PINNED.md > project > bot > operator`.
- Core session, runner, and store modules interact with memory only through `MemoryAdapter`,
  leaving the `Session Event Log` as the neutral ground truth for any future adapter.
