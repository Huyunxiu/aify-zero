# Derived trace spans and read-time view projection

The **Session Event Log** (`events.jsonl` / `events.jsonl.zst`, ADR-0048, ADR-0063) keeps every
session compact and durable on disk, while `requests/<sha256>` deduplicates prompt and tool
bodies. However, three new capabilities break the previous read-model shape: interactive **Trace
View** inspection, read-only Assistant self-analysis of latency and token spend, and extensible
transcript display modes (`concise`, `standard`, `detailed`, or custom filters). Previously,
failed or retried model attempts were discarded, human approval wait time was mixed into turn
duration, sidecar calls and background **Jobs** lacked unified records, and `turn.summary`
hardcoded three fixed step-pointer lists for one chat layout.

We keep the **Session Event Log** as the sole source of truth, append settled `trace.span`
facts (`v: 1`) aligned with W3C Trace Context, OpenTelemetry GenAI (`gen_ai.*`), and ATIF v2.0
flat lineage (`root_session_id`), and maintain three purely derivable SQLite index tables
(`trace_span`, `step_index`, `step_tag`) with zero `@opentelemetry/*` SDK dependencies:

- **Open-extensible `trace_span` + in-memory `LiveSpanRegistry`**: Fixed columns store only
  invariant physics (tree IDs, `root_session_id`, timestamps, duration, TTFT, TPOT, human wait,
  token and cache counts, byte sizes, and `event_seq`). Concept classification uses an open
  dotted `kind`, universal `(entity_kind, entity_id)`, and an open `attrs` JSON bag so new
  activities, plugins, or tools require zero schema migrations. Live in-flight spans stay in a
  lightweight in-memory registry merged at read time, avoiding double disk writes while keeping
  stuck runs visible in real time.
- **Facts at write time, View Projection at read time**: `step_index` encodes objective step
  facts as integer bitmasks (`facet_mask`, `action_mask`) inside a covering B-tree index, and
  `step_tag` provides an exact B-tree inverted index over namespaced tags (`tool:*`, `entity:*`,
  `plugin:*`). `View Projection` presets and custom rules compile to pure indexed SQL with
  `stepLimitPerTurn` caps, replacing hardcoded step pointers in `turn.summary` with zero `LIKE`
  scans and zero backfills when display rules change.

## Considered Options

- **Store spans and steps directly in SQLite or add DuckDB.** Putting large tool outputs in
  SQLite bloats `local.db` and defeats ADR-0063 cold zstd sealing; adding DuckDB introduces a
  30–50 MB native binary, weak single-row live write ergonomics, and dual-database sync.
- **Adopt `@opentelemetry/sdk-node` and AI SDK `experimental_telemetry` as the capture engine.**
  OTel SDK is an export pipeline rather than a local query store, and AI SDK telemetry cannot
  observe Aify Zero's kernel-managed tool execution, hooks, Approval Judge, human wait, retries,
  or Subagent tree. Aligning IDs and field semantics with OTel GenAI gives clean future OTLP
  export without SDK weight.
- **Bake display tiers (`prominent` / `routine`) at write time or keep `turn.summary` pointers.**
  Freezing UI opinions at write time requires data migrations whenever display rules change or a
  new surfaced tool arrives.

## Consequences

- Trace overviews, filtered span queries, and transcript projections read SQLite WAL indexes
  with zero `JsonlEventLog` lock contention; only single-span detail reads `events.jsonl` and
  `requests/<sha256>`.
- Failed or retried LLM attempts write `trace.span` (`kind: "llm.retry"`) and never enter
  `step.settle`, `projectHistory`, or `completedAssistantSteps`.
- All three derived tables (`trace_span`, `step_index`, `step_tag`) rebuild deterministically
  from `events.jsonl` during recovery and respect `Fork` zero-copy lineage without filtering
  soft-deleted ancestor sessions.
