# A session shows its background work in a dock above the Composer

One session runs `Subagent` rows, `Job` entries, and `Timer` rows outside its current
request. The backend reads all three in one call, streams one live snapshot per change, and
stops, kills, or cancels one unit without a completion notice
([ADR 0052](./0052-background-activity-control-and-stream.md)).

Three places can hold that work on screen. Each one answers a different question:

- A **dock** above the Composer says what runs and stops it. It costs no width and lives
  beside the place the reader types, but a popover is a poor place for a long log.
- A **panel view** holds the whole answer: list, live output, and settled work. It is hidden
  behind a toggle and takes half the window while it is open.
- A **band** at the live edge of the transcript reads as part of the record. It duplicates
  the subagent cards that the collapsed Step Chain already surfaces, and it leaves as soon
  as the last unit settles, so it is not an archive.

## Decision

- **The dock is the surface.** It shows one chip per kind while something runs, opens the
  units of that kind in a popover, and lets the reader stop, kill, or cancel one unit
  without leaving the session.
- **The panel's `Activity View` is the dock's depth.** The action at the end of the dock
  asks the session panel for that view. The view holds the long log, the controls, and the
  settled units; a job opens its output under its own row, and the view keeps that answer,
  so a job that settles while it is read does not take its log away.
- **The band leaves the repository.** A second live surface in the record repeats the
  record's own subagent cards, and it cannot show settled work.
- **No layout preference remains.** The dock is the only ambient surface, so there is no
  choice to store and no switch in the header.

## Considered options

- **The panel as the primary surface.** It is the most complete surface, and a reader who
  never opens the panel would never learn that work runs. The dock gives that notice without
  the width.
- **The band as the primary surface.** It reads well while the work is the story of the
  turn. It is not an archive, it duplicates existing cards, and on a long transcript the
  reader must be at the end to see it.
- **Ship all three with a stored preference.** Three answers to one question cost three
  maintenance paths, and a preference makes a reader choose before knowing the difference.
- **Keep the dock only, with no panel view.** The popover is enough for a command that
  prints a few lines. A build log or a settled job is not, and the dock would then hide the
  output it exists to reveal.

## Consequences

- A reader learns that work runs from the dock, which sits above the Composer. A reader who
  hides the Composer does not see it; the panel's view stays open on its own when a reader
  opens it.
- The dock hides when nothing runs. Settled work lives in the panel's finished group and in
  the record's notices, not in the dock.
- The popover holds short output; the action at the end of the row opens the panel for a
  long log. The panel remembers nothing about the dock's selection.
- The `Activity View` is still reachable from a new tab, so a reader who prefers the panel
  can keep it open.
- `background-activity` in the fake provider starts the scene: three background jobs, three
  slow subagents, and two timers, so a reader sees what several units of a kind look like. See
  [`docs/testing/fake-provider.md`](../testing/fake-provider.md).
