# Automations

An Automation is a recurring task that belongs to a Bot, not to a chat. A person creates
one by hand on `/automations` or asks a chat to create it, and every firing runs in an
**Automation Session** the sidebar collects in its own `Automations` group. This file
covers the overview, the Automation page, the editor, the firing, and the delete path.

## Sub-features

- The `Automations` button sits in the sidebar header directly below `New Session` and
  carries a badge: waiting approvals first, then unread runs.
- `/automations` opens in the main content pane. The sidebar stays; the page is not a
  full-screen overlay, and the session that was open stays mounted behind it.
- The Automations list is one Island in the main pane, the same card that a session and the
  Settings screens use. The header stays, and the list scrolls inside the card.
- Clicking a row or card opens `/automations/$automationId` on `Overview`. The row
  menu's `Edit automation` opens `Overview` of the same page, and `New automation`
  opens `/automations/new`.
- The Automation page has two views, `Overview` and `Run history`, in a Segmented
  Control. The top row is a `My automations` breadcrumb and the Automation name. The next
  row holds the Segmented Control and `Run now`, with no divider below it. `Overview` is a
  narrow centered column with the name, the enabled switch, the
  Bot, the last update, `Trigger`, `Instructions`, and `Capabilities & access`. The name
  is a text field. `Instructions` uses the shared Composer: the editor holds the prompt, the
  `/` menu lists the skills available to the selected Bot and Project, and the toolbar
  holds ModelSelect and ApprovalPolicySelect. Under the Composer, the BotSelect sits on the
  left of the ProjectSelect. The Trigger is the Compact editor: Minutes, Hours, Hourly,
  Daily, Weekly, and Monthly, plus an optional Firing Window. The daily, weekly, and
  monthly time uses segmented time fields. The window uses a calendar date picker and
  segmented time fields for each end. Enabling an empty window starts both ends at the
  current local minute, and a check-the-dates error sits at the right end of the range
  hint.
  `Capabilities & access` has the Output Mode selector and the `Equivalent Tokens budget`
  selector (`Inherit Bot / global`, `Unlimited`, or `Custom`). `Custom` shows a numeric field;
  an invalid value disables Save. The enabled switch changes the draft.
  A change shows a sticky `You have unsaved changes` bar at the bottom with `Cancel` and
  `Save`. `Cancel` restores the saved values. `Save` updates the Automation and keeps the
  Overview open. The draft stays while another view is open. Leaving a dirty Overview, or
  switching it to `Run history`, asks first: `Cancel` stays, `Save` saves and leaves, and
  `Discard` drops the draft and leaves. The dialog uses the default size, with `Discard`
  first.
- In `Instructions`, a skill from the `/` menu is stored as a link in the prompt. A Bot or
  Project change refreshes the menu. When a skill path is not available, the Composer names
  the skill and blocks the save. The 4,000-character prompt limit counts the stored text,
  including skill links. Without an available Model, an alert shows and the save is disabled.
  Enter inserts a newline; Command+Enter or Control+Enter saves.
- `Run history` starts with no run selected. It lists the runs on the left, and choosing a
  run shows its Session in a separate Island on the right. On narrow windows the Session
  replaces the list and a back button returns to it.
- The Automations list defaults to Table view and has a Grid/Table toggle, a search over name,
  prompt, Bot, and Project, and `Awaiting review` / `Paused` filters. Table rows show
  Name, Schedule, Bot, Project, Runs, Next run, the Enabled switch, and the row
  `Automation actions` menu (`Run now`, `Edit automation`, `Created from` when the
  Automation came from a chat, `Delete automation`). Cards show name, prompt, schedule,
  Bot, and Project. In Table view, Schedule hides below `md`, Bot and Runs below `sm`,
  and Project and Next run below `lg`; a row whose switch is off says `Paused`, or `Ended`
  when its window has ended. A filtered-empty list
  says `No automations match these filters.` and offers `Clear filters`. The table uses
  the shared `Table` component on a card surface: cells center vertically, data columns
  align left, column dividers are omitted, and the action column sits at the right edge.
- The New Automation page uses the same page header and `Overview` editor as an existing
  Automation. Its bar offers `Create` after a change, and `Create` opens the new
  Automation on `Overview`. It takes an optional Name, Prompt, Bot, Project, Model and
  effort, Approval Policy, Output Mode (`Merged output` / `Isolated output`), Equivalent Tokens
  budget (`Inherit Bot / global` / `Unlimited` / `Custom`), a recurrence rule (Minutes, Hours,
  Hourly, Daily, Weekly, or Monthly), and an optional Firing Window. Model, effort, policy, and
  budget inherit the Bot default when left alone.
- The Time Zone line names the zone the rule freezes, or says the rule follows this
  machine's clock when the setting is empty. A calendar rule keeps the zone it was
  written in.
- `Run now` in the view row or the row menu fires immediately, ignores the Firing Window,
  and leaves the scheduled time alone. With Isolated output, a run whose previous run is
  still active is skipped
  and the toast says `The previous run is still going, so this run was skipped.`
- The first run creates the sidebar folder: the name, and one count at the right edge. A
  run that waits for review replaces the count with its review badge. An Automation with
  no run has no folder.
- The `Automations` group uses the Bots and Projects group pattern. Its title folds the
  list and has a `New automation` action. A folder row expands its runs, and an expanded
  run is a session row with status, title, and relative time. A run row reads
  `YYYY-MM-DD HH:mm · <summary>` and opens its Session.
- The folder menu holds exactly one item, `Open automation`, which opens that Automation
  on `Overview`.
- Pausing keeps the configured time; re-enabling computes the next strictly future firing
  on the same interval grid, so a pause never fires a backlog and an interval keeps its
  phase.
- Deleting asks first and names how many runs go with it. The run sessions go through
  the same Delete Session lifecycle as a session (subtree, memory state, inbox/outbox,
  timers, background work, Sandboxes); the API answers `{ deleted, deletedSessionIds }`.
  Any running run (or busy Side Session) refuses the whole delete with `SESSION_BUSY`
  before a session is removed, and the Automation stays. The chat it was created from
  stays.

## How to get to it (user POV)

Open the app and press `Automations` under `New Session`. Press `New automation`, fill the
Prompt, pick a Model, choose a rule, optionally set a Firing Window, and press `Create`.
The new Automation opens on `Overview`, and the sidebar has no folder yet.

Press `Run now` in the view row. The toast says the Automation is running, the page
shows the run, and the Session appears in the Island beside it after a few seconds. A
folder grows in the sidebar. Use the `My automations` breadcrumb or the folder's
`Open automation` to return.

## Driving it with the scene

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario docs/verify-aify-zero/scenes/automations.json
# second terminal, after `[verify] ready`:
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature automations
```

The scene answers the title pass and one run. The driver asserts, in this order: the scene
holds no Automation, the sidebar button opens `/automations` with `New Session` still
there, the empty state shows, the Overview shows the labels a person picked rather than
wire values, the Time Zone line prints no raw setting, the Overview creates one with a
Model, a monthly rule on day 15, and a Firing Window, and the driver reads back the monthly
rule and both window bounds from the API, the new Automation opens on `Overview`, `Run now`
leaves `dueAt` alone, the sidebar gains its folder, the run settles with a
`YYYY-MM-DD HH:mm · <summary>` title, the badge counts it unread, the run row opens in the
separate Session Island, the folder's `Open automation` returns to `Overview`, and the
delete leaves both the Automation and its run unreadable through the API.

The headless case also checks the Automations list Table/Grid views. It checks the
unavailable-model alert and disabled `Create` before a Model is picked, picks a skill from
`/` and saves its tag, proves that Enter inserts a newline and Control+Enter saves, selects
the Monthly rule with a Firing Window, saves the name in place, and reads the rule and both
bounds back in the editable Overview. It checks that a new Automation opens on `Overview`,
that an unsaved Overview asks before leaving, that a window range starts at the current
date, and that the range error sits with its hint. It checks that `Run now` uses the
default Button and that the view row has no bottom divider. In the sidebar, it checks that
the group title's `New automation` action opens the New Automation page and that expanding
a folder shows its run row.

The same path as a headless case, on its own stack:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/automation.e2e.ts
```

## Gotchas

- A Bot with no default Model refuses an Automation that names none, with
  `AUTOMATION_MODEL_REQUIRED`. The Overview shows the unavailable-model alert and disables
  the save until a Model is available. This is a 400 with copy, not an internal error.
- A scene serves one pass: the fake provider consumes each rule once. Start a fresh scene
  for every drive, and stop the old one first.
- `Run now` does not move the next scheduled time and ignores the Firing Window. If `dueAt`
  changed, the streaming path ran instead of the manual one.
- Opening `/automations` does not cover the sidebar. If the sidebar is gone, the route
  took the overlay path that Settings uses.
- A run that waits for approval keeps the badge on the approval count, which wins over the
  unread count.
- Deleting an Automation while any of its runs is running answers `SESSION_BUSY` and
  changes nothing. Wait for the run to finish, then delete.
- A Run history address names the selected run with `?run=<sessionId>`. A reload opens the
  same run. Without `run`, no run is selected; the list stands alone in the page Island.
- `/automations?automationId=<id>` still marks one overview row. `Open automation` opens
  the Automation page instead; it does not return to the overview.
- An Automation address without `tab` opens `Overview`; `Run history` uses `?tab=runs`.
  `?tab=overview` remains an alias that opens `Overview`.
