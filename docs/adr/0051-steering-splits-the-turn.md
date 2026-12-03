# Steering splits the turn for an IM transcript

One `Run` previously produced one `Assistant Turn`. `Steering` messages and mid-run completion
notices entered that turn as inline steps inside its `Step Chain`. When the session panel moves
to an IM-style transcript with collapsed step chains, inline steering messages and started
subagents disappear inside the collapsed block. Long tasks that run for 24 hours also expose
two scaling limits: first-screen loading reads every `step.settle` event in the session, and
`recomputeTurnSummaryIn` rescans every settled step of a turn when a new step settles ($O(N^2)$).

## Decision

- **Steering and mid-run notices split the turn.** At a clean step boundary inside a live `Run`,
  incoming `Steering` messages or mid-run notices settle the running assistant turn as `done`,
  write one `User Turn` per item (with its source marker and, for completion notices,
  `noticeRef`), and open a new `Assistant Turn` in the same `Run`. One turn equals one IM entry.
- **Turn Summary is an incremental index with `stepSeq` pointers.** Each `step.settle` updates
  `turn.summary` in $O(1)$ without rescanning earlier steps. Following ADR-0048 ("a key may be
  redundant, a body may not"), `turn.summary` keeps only metadata (step counts and action summary)
  and `stepSeq` pointers into `session_event` for the final answer, started subagents, and
  pending approvals or questionnaires.
- **Two-level pagination bounds 24-hour sessions.** Opening a session loads the latest page of
  turns (paging older turns upward) and fetches only the pointed-to `stepSeq` rows plus live
  child `session.status` values for surfaced subagent cards; collapsed intermediate steps are not
  read. Opening a `Step Chain` pages `session_event` backward from the newest steps (for example,
  50 steps per page, with a control to load earlier steps).
- **IM transcript rules:**
  - `Step Chain` starts collapsed for both running and finished turns. A plain-text reply with no
    tool, reasoning, or retry steps omits the chain header. A running collapsed header shows the
    active step summary and elapsed time.
  - Started subagent cards surface under the collapsed header (for both running and finished
    turns, between the header and the final answer) and hide when the chain opens so each
    subagent renders once in step order. Clicking a card opens `Subagent View` (ADR-0035).
  - Pending tool approvals and questionnaires surface outside a collapsed chain and move back
    inside once answered. Completion notices and timers render as top-level system strips, not
    user bubbles.
  - Each assistant turn shows only its final text part as the reply; earlier text stays in the
    chain as notes. Copy and `Fork` actions appear only on assistant turns with final answer text;
    an intermediate assistant turn settled by steering shows no empty reply or empty action bar.
  - `Session Outline` derives from the loaded turns and treats user steering turns as `Question`
    entries. `Subagent View` shares the same transcript renderer (ADR-0035).
- **Clean break for old sessions.** Legacy sessions with inline `steering` steps are not
  migrated and may be deleted. A turn written before the summary writer filled the column has a
  `NULL` summary and no `stepSeq` pointers; the reader loads its whole chain, so its answer stays
  visible.

## Considered Options

- **Keep the monolithic `Turn` and add a `Segment` read model.** Rejected. It creates two parallel
  coordinate systems (`Turn` and `Segment`) across pagination, step-range queries, and forks,
  while 24-hour unsteered turns still require incremental summary indexing and paginated step
  loading.
- **Copy full answer and subagent bodies into `turn.summary`.** Rejected. It breaks ADR-0048's
  single-body rule and risks drift across updates.
- **Load the full 24-hour `Session Outline` upfront.** Deferred. It keeps first-screen queries
  bounded and avoids cross-page scroll gaps; the outline grows as the reader loads older pages.
- **Backfill `turn.summary` on the first read of an unindexed turn.** Rejected. A read must not
  write: a page served to one reader would rewrite shared rows. The reader falls back to the
  whole chain instead, and the fallback disappears when no `NULL` summary remains.

## Consequences

- Storage (`turn_table`), zero-copy forks (ADR-0049), API pagination, and the IM UI share one
  unit (`Turn`).
- Mid-run completion notices now land as `User Turn`s carrying `noticeRef`, making
  `cutsPendingWork` consistent for both queued and mid-run notices.
- First-screen open cost depends only on page size, not on total 24-hour step count, and
  per-step summary maintenance drops from $O(N^2)$ to $O(1)$. One exception: a turn with a `NULL`
  summary costs one whole-chain read on every page that holds it, until such rows are gone.
- Legacy sessions written before this change are not migrated and may be deleted.
