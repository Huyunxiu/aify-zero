# Turn Usage is not Context Occupancy

A reader asks two questions about one answer: "How many tokens did it spend?" and "How full is
the context now?" The interface gave one number for both. A turn stored only the usage of its
last step, so a turn of five calls reported the spend of one. The Composer drew that number
against the model's window as if it were the size of the prompt. After a compaction the number
was stale, and the record held no size of the footprint at all. The record also held no time:
a reader could not tell a slow model from a slow tool.

The two questions have different answers with different scopes. A turn's spend grows with every
call it makes. Its footprint is the size of the last call, and it can fall while the spend
rises. Time is a third fact again: a turn can spend seconds in a tool without the model
working.

## Decision

- **One turn holds three separate facts.** Turn Usage is the sum of the completed assistant
  steps of the turn. Turn Performance is the work of those steps in time: the end-to-end
  duration, the model and tool shares, the first step's time to first output, and the output
  rate weighted by the time each step streamed. Context Occupancy is the token footprint the
  next call reads: the last completed step's total tokens, or a newer compaction checkpoint.
- **Only a completed model call counts.** A `session.title` step, a compaction step, a step
  that still streams, and an attempt the turn retried do not enter Turn Usage or Turn
  Performance. The total then equals the sum of the answers a reader can see, and the sum of
  the visible turns equals the session total.
- **The turn settles the numbers once.** The loop reduces the steps the turn holds at
  `turn.settle`. It writes the result to the header, the turn row, and the Session Event Log,
  and the `turn.finish` event carries the same facts to the reader who watched the run. A
  steering split settles the turn it ended, so each split turn reports its own spend. A turn
  resumed after an answered call reads its earlier steps from the record, so the sum covers
  the whole turn across a restart.
- **A transcript read does not reduce a step chain.** The page sends the stored header facts.
  It also states the totals of the turns older than the page, so a reader adds one prefix to
  what it holds and gets the session total without the older turns. A Fork shares the turns of
  its source, and the same walk gives its branch the same totals.
- **The reader replaces the prefix, it does not add to it.** An older page arrives with the
  totals of the turns still older than it. Replacing the prefix keeps the sum exact: no turn is
  counted twice, and no page costs a second query.
- **Context Occupancy reads the newest fact.** A compaction states the size of the prompt that
  replaced the history. A completed step of a running turn is the live footprint. A settled
  turn's header covers a call whose step the reader never loaded. A step the reader holds is
  the last resort for a turn saved before the header held a footprint.

## Considered Options

- **Keep the last step's usage.** It is one field and no code. It answers the wrong question: a
  five-step turn reports one step, and a tool-only turn after a compaction reports zero.
- **Reduce the step chain on every read.** It is always correct and never stored. It makes the
  first screen scan the whole turn, and two readers of one turn can disagree while a step still
  streams.
- **Count every step, including title and compaction calls.** The total would include work that
  no answer shows, and the sum of the visible turns would not equal the session total.
- **Compute the session total from the loaded turns.** It is one pass and no server change. It
  is wrong on a long session: the turns before the first page are not loaded, and a Fork needs
  the turns of its source.
- **Add columns for the numbers.** The JSON detail column already holds the turn header facts,
  and no query filters on the value. A column would be a second place to update.

## Consequences

- A turn saved before this change shows its token button only when its stored usage exists, and
  it shows no performance section. A reader loses nothing that the record holds.
- A provider may report input and output without a total. The reader adds the two in that case,
  and treats a missing count as "not reported", never as zero.
- A turn whose provider reports no timing settles no performance, and the Popover leaves the
  section out instead of showing zeros.
- A chat completion stream states its counts only when the request asks for them, so the gateway
  sets `include_usage`. An endpoint that answers without counts settles no usage: the reader
  shows no token button, and the Composer shows no gauge instead of `0%`.
- A turn resumed after an answered call keeps its first start time, so its duration covers the
  wait. The model and tool shares then explain the work, not the whole total: the total is what
  the reader waited.
- The subagent view reads the same header facts as the main transcript, so a subagent turn needs
  no separate path.
- The Session Event Log stays the only truth: the `turn.settle` payload carries the three facts,
  and a rebuild from events equals the stored turn row (ADR-0048).
- The record gains no SQL migration: the facts live in the JSON detail column of the turn row.
- Pagination stays one pass per page: the prefix totals are computed during the branch walk, so a
  long session costs no extra query.
