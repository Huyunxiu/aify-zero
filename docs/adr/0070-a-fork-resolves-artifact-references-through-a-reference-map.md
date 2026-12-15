# A fork resolves artifact references through a reference map

A `Fork` reads the turns of the session above it and keeps no turn rows of its own. When the
Fork is made, it copies the pre-fork `Artifact` rows with new ids and keeps the source bytes
zero-copy. The inherited turns still name the source `Artifact` ids. Without a mapping, a
reader of an inherited turn asks the Fork for an `Artifact` that it does not hold and falls
back to a different one.

The Fork records one **Fork Artifact Reference** for every source `Artifact` id it can
inherit. The row maps the source id to the Fork's copied `Artifact` id. A `Fork` of a `Fork`
also copies the source session's references, so every ancestor id reaches the newest copy.
The revision number needs no row: `copyForFork` keeps the numbers it copies.

Every turn and step reader resolves the `Artifact` ids in a `Turn Summary` and in a settled
`tool-present-artifact` output through this map before it returns them. The raw Session
Event Log is not a turn reader, so it stays unchanged. The source session has no reference
rows and reads its own ids. An `Artifact` that the Fork deletes has no live target, so its
source id does not resolve.

## Considered Options

- **Rewrite the source turn bodies**: the source record is immutable, and copying all turns
  would change what a `Fork` is.
- **Look up the target by `key` and revision number**: a deleted `Artifact` can free a `key`
  for reuse, so the lookup can name the wrong `Artifact`; it is not an id mapping.
- **Keep the UI fallback to the newest `Artifact`**: it opens a different deliverable than
  the Strip card names and hides the missing reference.
- **Store only a source id on each copied `Artifact` row**: a `Turn Summary` and a step hold
  an id, not the row that copied it, and a chain of Forks needs every ancestor id.

## Consequences

- A Strip card in an inherited turn opens the Fork's copied `Artifact` and its exact revision.
- A chain of Forks resolves source ids from every ancestor to its own copy.
- The source session, zero-copy bytes, and immutable revisions keep their behaviour.
- A copied `Artifact` or revision that is deleted stops resolving; the `Artifacts View`
  reports that it is unavailable instead of opening the newest `Artifact`.
