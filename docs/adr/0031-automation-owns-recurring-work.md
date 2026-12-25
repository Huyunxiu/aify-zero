# An Automation owns recurring work

A Timer is one wake-up of one Session. A person who wants "every morning at nine, check
the build" today gets a second kind of Timer: a Schedule, held as a nullable `recurrence`
column on `timer` (ADR 0018). That shape serves the mechanism, not the person. The
Schedule lives and dies with one chat. It cannot be seen in one place. It cannot be
paused, edited, or started now. Its whole instruction must fit in one 200-character note.
And it has no way to give each run a clean Session.

So this ADR removes the Schedule and gives recurring work its own top-level object: the
**Automation**. A Timer keeps one job only: it wakes its Session once. An Automation owns
the rule, the instruction, and the run settings, and it outlives the chat that made it.
This ADR supersedes ADR 0018.

## The shape

An Automation is a row in `automation`: `name`, `prompt` (up to 4,000 characters),
`botId`, `projectId`, `model`, `modelEffort`, `approvalPolicy`, `outputMode`,
`recurrence`, `startsAt`, `endsAt`, `enabled`, `dueAt`, `mergedSessionId`, and
`sourceSessionId`. It is not a Session and it is not a Timer. Both remain, and each keeps
one meaning.

A run of an Automation is a Session with `kind = "automation"` and `automationId` set.
Every query that lists a Session for a person names `kind = "main"`, so a run never enters
the Bot list or the Project list. The sidebar has a separate `Automations` group, and it
shows only Automations that have at least one run.

`sourceSessionId` is provenance only. It records the chat that asked for the Automation,
and no delete cascades from it in either direction.

## The rule

ADR 0088 extends the rule of ADR 0018 with a monthly rule and an optional Firing Window.
The stored rule is `daily`, `weekly`, `monthly`, or `interval`, and one pure function finds
the next firing. A calendar rule freezes the IANA Time Zone at write time. The time zone
comes from the user setting. An interval rule has no Time Zone. ADR 0088 defines the
Firing Window.

These properties come from that one function:

- The first firing is the first time the rule and the window allow, after now. There is no
  "run once immediately" exception. A future `startsAt` is the first firing.
- After downtime, missed occurrences collapse into one catch-up firing, with the lateness
  in the notice, but only if the catch-up is inside the Firing Window. The scan passes
  `after: now`, not the missed `dueAt`.
- An `interval` keeps its phase: it counts from the old `dueAt`, so a late scan does not
  move the cadence. An edit or resume that does not change the rule or the start keeps the
  phase.

`dueAt` is the next scheduled firing. If no firing fits the Firing Window, the Automation
pauses and `dueAt` keeps the next candidate. `Run now` bypasses the Firing Window, fires
through the same path, and leaves `dueAt` alone, so a test run cannot move the cadence.

Disabling an Automation is a pause, not a delete. Setting `enabled` back to true computes
the next strictly future firing that fits the window. If no such firing exists, the row
stays paused, so an unpause never runs a backlog.

## The run

The scan loop is the Timer loop's shape at the same cadence, with one more decision before
the inbox item: which Session receives the run.

- **Merged Output** reuses `mergedSessionId` while that Session exists and still matches
  the current Bot and Project. If it does not, the Automation starts a new merged Session
  and replaces the pointer, and the previous Session stays in the folder as history.
- **Isolated Output** starts a new Session for each firing. If the previous run is still
  running or waits for approval, the firing is skipped and `dueAt` still moves: a stalled
  approval must not collect a queue of Sessions.

One transaction covers the run Session, the inbox item, and the new `dueAt`. The loop
wakes the Session after the commit. That is the same boundary ADR 0012 and ADR 0016 set:
the scan loop does not start a run.

The inbox item is written with the existing notice shape, so a run reads a user Turn with
one system Step whose source is `automation`. The title of a run Session is
`YYYY-MM-DD HH:mm · <summary>`. It starts as the stamp and the first line of the Prompt, and
the title pass replaces that line with a summary when the first Turn settles. A merged
Session takes the stamp of its newest firing and keeps the summary it has. Three functions
in `agent-client` write every one of those shapes and read one separator, so the store and
the title pass cannot disagree about it.

The Model of a run comes from the Automation, then from its Bot. The Bot answers for the
work it owns, so the user default Model is not in this chain: an Operator who wants another
Model states it. Both write paths apply the rule, so an edit cannot leave a row that could
never start either; the refusal reaches the client as a 400 that names the reason.

The Approval Policy is the Automation's own: the form starts it at the Bot's default, and a
later Bot change keeps the policy while the Model follows the new Bot. One is a choice the
Operator made, and the other is a setting the Bot owns.

A row that still cannot start keeps its `dueAt`. The scan skips it, logs one warning per
scan, and tries again next minute. This is not the overlap rule above: nothing was started, so no
firing is owed. Moving `dueAt` past it would drop the occurrence for good, and the Operator
who sets a Model a minute later would never learn that the work did not happen.

An Automation run reads Bot Memory as any Session does. It is not a `main` Session, so it
is outside Memory Consolidation and Transcript Recall, and its output does not dilute the
memory of a Bot.

## API and tools

An `automation` router serves the page: list, get, create, update, delete, run now, the
folders with their counts, and a badge. The badge counts `wait_review` runs first and
unread runs second, because an approval is the one thing an unattended run cannot finish
alone.

Four chat tools manage the Automations of one Bot: `automation-create`, `automation-list`,
`automation-update`, and `automation-delete`. They sit behind a Bot tool group named
`automations`, which is on by default. A Subagent never gets them: it has no queue that
could wake a run later.

## Considered Options

- **Add `enabled`, an edit path, and a view to the Schedule.** This is the smallest change,
  and it is the option this ADR rejects. The Session-bound note stays the instruction, so a
  run can never be longer than 200 characters and can never start in a clean Session. The
  Session list either shows recurring runs or does not, and both answers are wrong: one
  floods it and one hides the work. A pause column also needs a second answer that the
  `timer` invariant cannot give: what happens to the occurrences missed while paused.
- **A second table and keep `timer` as it is.** Two stores, two scan loops, and two id
  spaces for `timer-list`. The model would first have to decide which kind an id is.
- **Keep the rule on the Session and make Sessions per run.** The rule then belongs to a
  Session that the delete of a chat removes. It also makes "the same recurring task" a
  collection of unrelated Sessions with no row that names them together.
- **One Session per Automation, always.** No mode choice, no folder. But an automation that
  writes a report every day would read yesterday's run as context, and an automation that
  checks a clean build would carry stale state. The mode is the answer to that split.
- **Isolated only.** Clean runs, but a chatty daily check loses the context a person asked
  for. Merged is the cheaper default and the one most people mean.
- **A cron string as the stored rule.** More expressive, but `interval` is an absolute
  cadence and cron models the wall clock only. Every accepted rule would also have to read
  back as a sentence, or the notice shows raw syntax.
- **A per-Automation time zone picker.** Later, if people ask. Today the setting is the one
  answer, and the rule keeps it.
- **A run is a `main` Session with a hidden flag.** `kind` already answers "which list is
  this in". A second flag would be a second authority over the same question.
- **Delete the runs with the Automation, hard.** Soft delete is the Session rule (ADR
  0022), and the folder history is what a person reads after a mistake.

## Consequences

- The `Schedule` concept is gone: no `schedule-set` tool, no `recurrence` column on
  `timer`, and no `pendingSchedules` count. Old `timer` rows with a rule are not migrated:
  the feature was unreleased.
- `timer` keeps one meaning again: a row is pending work that fires once, and the row goes
  away when it fires.
- A Session kind is now `main`, `subagent`, `side`, or `automation`. Every list and every
  memory read that meant "a Session a person uses" must say `kind = "main"`; one missing
  condition fills the sidebar.
- An Automation outlives its chat. Deleting the chat does nothing to it. Deleting the
  Automation soft-deletes its runs and leaves the chat alone.
- The badge and the folder counts are projections of `session`, not stored numbers. A
  wrong count is a wrong query, never stale state.
- The Automation page is a main-pane screen, not an overlay: the sidebar stays, and the
  active Session stays mounted behind it.
