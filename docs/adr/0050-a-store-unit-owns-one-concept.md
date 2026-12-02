# A store unit owns one concept and takes its handle

`packages/server/src/storage/sqlite-store.ts` was 2255 lines. One class, `SQLiteStore`, served eight concepts: session, turn, step, session event, inbox, outbox, timer, and run. The
class satisfied five ports, and its file name said nothing about its content. A test could not
pin one concept, because each test built the whole store.

The adapter now has one file for each concept under `storage/`. Each file holds a class that
takes a handle — `db` or a transaction — and satisfies the part of the port that it owns,
written as `implements Pick<AgentStore, "...">`. A unit that is a complete port implements
that port itself: the timer unit and the outbox unit do, because `TimerStore` and
`OutboxStore` each cover one concept. Those two units carry the name of their port, so their
files and the façade import the port as `…Port`. The handle type is one shared module,
`types.ts`. `session-record.ts` holds the write protocol of the session record: append an
event, allocate a step sequence, settle a turn, recompute a summary, and move the head. It
exports functions, because no port names it. `SQLiteStore` stays as a façade of one-line
delegations, and it holds no SQL. It re-exports the three page-size constants, so no caller
changes an import path.

The transaction follows the rule, not the class. A unit opens the transaction of its own port
method. Inside that transaction it calls the `*In(handle, …)` function of another unit when
the rule needs a second concept. Thus a file that imports another file is a rule that needs a
second concept, and the import list shows it. A due timer lands its inbox item through
`landTimerInboxItemIn`, because the inbox owns how an item enters the queue.

Two session rules write another unit's table in their own transaction. `deleteSession`
deletes the inbox items, the outbox items, and the timers of the subtree. `markSessionRead`
expires the outbox items of the session. Each is one rule with one author, in
`session-store.ts`, and these two are the stated exceptions. A delete is soft (ADR 0022), so
a foreign key cannot carry the cascade: the session row stays.

## Considered Options

- **One sub-directory for each concept**: navigation gains nothing when a directory holds one
  class, and a delete would walk four directories.
- **Real DDD aggregates, one transaction for each aggregate**: five current transactions span
  aggregates. Eventual consistency between them is a product change, not a file split. One
  process with one SQLite file gives DDD repositories no remote store to hide.
- **A `transaction()` method on the façade**: any caller could open a transaction across
  concepts, which hides the seam that this change makes visible.
- **`ON DELETE CASCADE` for Delete Session**: a soft delete keeps the session row, so no
  cascade fires.
- **Pruning the four port methods that no production code calls**: they are methods of
  `AgentStore`, and the tests of the agent package implement them. The port shrinks in its own
  change.

## Consequences

- A file name says which concept it holds, and a test can now reach one concept. The
  existing tests still build the façade, because this change keeps them unchanged. The move
  to the narrow seams is a later change.
- The façade has one form: a delegation. SQL in `sqlite-store.ts` is an error.
- A new rule that needs two concepts needs a decision about where it lives. The import list
  makes that decision visible.
- The router and the services keep one import. `SQLiteStore` still satisfies every port.
- The comments that moved became English, because the comment check reads a moved line as a
  new line (see `docs/agents/language.md`).
- The four port methods still have no production caller. The port keeps them.
- The step-settle write shape and the turn-row upsert shape each appear in more than one
  file, as they did before. This change moves code. It does not merge code.
- `getTurnRecord` lives in the outbox unit, because `OutboxStore` names it. It reads a turn,
  so that file holds one read of another concept on purpose.
