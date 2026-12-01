# The Session Event Log Is the Only Truth of a Session

A session answered four questions badly after a fault: which model a step used, which
Approval Policy it acted under, which system prompt the model saw, and which policy the
last run used. The first two were guesses, the third did not exist as a record, and the
last kept only its current value.

The cause was structural. `turn` and `step` rows were written as an upsert. A rewrite
replaced the earlier version. A failed step wrote no row at all. A crash left one flat
error on the turn. The live stream held events in memory only, and every `turn.start`
cleared its buffer: it was a screen, not a record. Attachments were the one sound part,
because a digest named them and they were written once.

## Decision

One append-only table, `session_event`, is the only truth of a session. A row is one
fact. The `turn` table becomes a read model that holds the branch structure and the entry
summary. The `step` table is deleted; a step exists only inside the events.

- **One transaction writes the fact and its row.** The write path appends the event and
  then writes the row it implies, in one transaction. The two cannot disagree.
- **The invariant is `turn ≡ reduce(session_event)`.** The reduce reads three types:
  `turn.begin` makes a header (and re-opens it when an approval answer continues the
  turn), `step.settle` keeps the last snapshot of one step, and `turn.settle` lands the
  ending. The remaining four types are facts for the timeline: `run.start`, `run.end`,
  `recovery`, and `action`.
- **A step records no start.** The start time is on the step's own creation, and the
  evidence when it is missing is on the turn. This is a decision, not an omission.
- **A turn and a run are pairs.** A missing `turn.settle` means the turn did not settle.
  A missing `run.end` means the run did not finish. A run that a newer one replaced gets
  its `run.end` from the successor, because the channel's gate drops the replaced run.
  Therefore an unpaired `run.start` has one meaning only: a crash.
- **The step contract carries its inputs.** The model and the provider move into
  `request`, beside the effort, the Approval Policy, the prompt digest, the section
  digests, and the tool list digest. The bodies are stored once, under `requests/` in the
  session directory, by the same content-addressed rule as attachments. A caller that
  cannot record a body leaves an empty digest, which a reader can tell from a real one.
- **The scale is the finest read point.** The Approval Policy and the model belong to the
  step: the step uses them when it decides to hold a tool call, and a future rule may
  apply them per step. The trigger belongs to the run, which has no finer reader.
- **A person's action is one fact with a `kind`.** `setting`, `approve`, `steer`, and
  `stop` are payload kinds, not event types: a new kind adds no type. The record is
  written even when the value did not change, because "I clicked and nothing happened" is
  the bug this record explains.
- **`seq` orders the record; `at` orders the timeline.** `seq` is `MAX(seq) + 1` inside
  the write transaction, and a unique index fails a second writer at once. The two clocks
  are never mixed.
- **A step keeps one position.** `stepSeq` is assigned when the step first settles and
  kept across rewrites; a new step appends after the last one. The turn's content index
  is not the authority, because a steering step can enter the content in the middle and
  the index of a later step would repeat a position that an event already holds.
- **Reads have four ranges.** A: the turn list reads only `turn`, so a long session opens
  at once. B: the step chain is one primitive that reads `(session_id, turn_id,
step_seq)`, reduces to the last snapshot per step, and serves both the list and an
  expanded turn. C: the model history starts at the turn the last compaction kept and
  still goes through the existing projection, which owns the boundary. D: the timeline
  orders every event by `seq`, from any point.
- **The switch is one step.** Old sessions may be deleted, so there is no migration and
  no double write. The write path writes events only, the read paths change together, and
  the `step` table is dropped.

Two rules follow from the design and apply to every future change:

1. A key may be redundant, a body may not. `turn_id`, `step_id`, `run_id`, and `step_seq`
   are projections of the payload, kept so a reader can page. A second copy of a body is
   not allowed.
2. A summary reduces only its own subject, and holds only what the first screen needs.
   A fact about another subject is a reference.

## Considered Options

- **Keep the JSONL ledger of AIFY0-146, one file per session.** Rejected. A file cannot
  join the row write in one transaction, so the row and the record can disagree; the table
  also gives `seq` a unique index that a second writer trips at once.
- **Double-write rows and events during a transition.** Rejected. Old sessions may be
  deleted, so a transition buys nothing and keeps two truths for a release.
- **Keep the `step` table as a cache beside the events.** Rejected. A cache is a second
  truth unless a rule says which one wins, and the ticket asks for one source.
- **Record the run id and the policy on the run only.** Rejected. The policy is used when
  a step decides to hold a call, and the model is read every step; the finest reader sets
  the scale.
- **Write the prompt and tool bodies inline in the event payload.** Rejected. The same
  prompt repeats on every step; a digest plus one stored object keeps one copy of the
  bytes and makes two steps comparable.

## Consequences

- A reader can rebuild every turn of a session from the record after the rows are gone. A
  test checks that the rows and the rebuilt turns are equal field by field, ignoring the
  auto-increment key.
- A failed write leaves no row. A crash leaves an unpaired `run.start`, and recovery
  records a `recovery` fact without closing the run, so the evidence survives.
- The turn list reads no step. An expanded turn pages its step chain. The model history
  reads from the last compaction boundary.
- Every step holds its input facts, including the prompt and tool digests. Two lies are
  impossible: a model that the step did not use, and a prompt that the model did not see.
- A superseded run cannot write to the record: its successor writes its end, and a late
  `onFinish` from the replaced run finds the end already written.
- A live row can be ahead of the record in one case only: a turn that an approval answer
  continues is `streaming` while the record's last `turn.settle` said `wait_review`. The
  `turn.begin` of the resume re-opens the turn in the reduce, so the two agree again at
  the next read.
- The cost is known. A step holds two or three events, and a rewrite keeps the earlier
  versions. A step chain page is the whole content of its steps, so the measured
  condition to shrink the page is a page over 200 ms or 2 MB. A new column is the second
  step, not a new table.
- The UI is unchanged in this release. The replay view, the timeline, export, retention,
  and the step-level compaction boundary are out of scope, and the record makes them
  possible.
- An upgraded database keeps its turn rows and loses their step chains: the `step` table
  is dropped, so a legacy turn reads as an empty chain with no summary. The ticket accepts
  deleting those sessions, and the host reads them without a crash.
