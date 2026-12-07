# A side session is a fork under a host

An Operator often wants to ask one related question — or run one parallel investigation —
while a Run is still going. Steering interrupts the run, a Fork copies nothing but leaves
the new branch in the session list, and a second window costs the whole screen. None of
them gives a place beside the current session to think in, with the same tools and the
same context, without disturbing the work at hand.

A Side Session is that place: a full session, attached to a host session, shown inside the
host's Session Panel.

## Decision

- **A Side Session is a `session` row with `kind: "side"`.** It has its own inbox, run,
  status, Sandbox (keyed by its own id), transcript, outbox items, and title. It is not a
  second table and not in-memory state: a refresh, a restart, or another window finds the
  same row.
- **The inherited history is a fork pointer, not a copy.** The row names the host in
  `parentSessionId` and the latest settled assistant turn of the host in
  `activeHeadId` + `forkedFromSessionId`, which is exactly the chain ADR-0049 defines. A
  read walks the pointer into the session that owns the turn, so creation costs one row
  and later turns of either session never enter the other's transcript or prefix cache.
  A host with no settled assistant turn yet still starts a Side Session; its head is
  empty, so the first run starts cleanly.
- **The host may be running.** Creation does not take the host's run lock and does not
  inspect its Background Activity. Unfinished Subagents, Jobs, and timers belong to the
  host and never block a side investigation.
- **A Side Session runs like a `main` session.** The runner start gates accept both
  kinds; only `subagent` runs are started by their supervising call. Boot recovery
  resumes an answered approval in a Side Session the same way, and the outbox records a
  notice for it like any other session.
- **The row is hidden from the session list.** `listSessions` keeps `kind: "main"`, and
  the switcher reads `listSideSessions(hostSessionId)` ordered by `updatedAt` descending.
  A host may hold several of them.
- **Promote moves the row in place.** `kind` becomes `main` and `parentSessionId` becomes
  NULL. `forkedFromSessionId`, `activeHeadId`, and `updatedAt` stay, so the inherited
  transcript stays readable and the session keeps its place in the order. No turn is
  copied, and the promoted session outlives the deletion of its former host. Promotion is
  allowed while the session runs: a run does not depend on its host.
- **Stop and delete respect the independence of the two sessions.** Stopping the host
  aborts only the host run; the subagent supervisor filters children to
  `kind: "subagent"`, so a side run and its queued items are untouched. Deleting a host is
  refused while any of its unpromoted Side Sessions runs; an idle host delete
  soft-deletes those rows and releases their Sandboxes in the same subtree walk, while a
  promoted row (with no host) is never in that subtree.

## Considered Options

- **A separate `side_chat` table or a new entity.** It would duplicate the turn, branch,
  inbox, outbox, and sandbox-key contracts, and every future session feature would need a
  second implementation. The row already holds everything a session needs.
- **An ephemeral, in-memory Side Session.** It loses the transcript on refresh, cannot
  receive an approval after a restart, and cannot become a top-level session without a
  copy.
- **A Fork plus a filter in the session list.** A Fork has no host, so a host delete
  could not find it and a promote could not exist; the lifetime rule would live in the
  UI instead of in the data.
- **Copy the host's turns into the Side Session.** It costs `N` turn rows per side
  session and needs a rule to keep the two copies from drifting. The pointer chain makes
  both unnecessary (ADR-0049).
- **Allow nested Side Sessions.** A side session is already one level beside a real
  session; nesting would need a host tree for no gain. `/btw` is therefore unavailable
  inside an unpromoted Side Session while `/compact` stays.

## Consequences

- A Side Session costs one row. The database does not grow with the host's history.
- A promoted session is indistinguishable from any other top-level session, including in
  the session list, the outbox, and notifications.
- The branch read must follow one more pointer level for a Side Session; it already does
  for a fork.
- A host delete now reads its side rows before it writes, so a busy side session is a
  refusal instead of silent data loss.
- A Side Session follows the host's current Model and effort. It has no model picker of
  its own, and promotion keeps whatever the row was last run with.
