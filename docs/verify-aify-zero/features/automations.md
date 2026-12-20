# Automations

An Automation is a recurring task that belongs to a Bot, not to a chat. A person creates
one by hand on `/automations` or asks a chat to create it, and every firing runs in an
**Automation Session** the sidebar collects in its own `Automations` group. This file
covers the page, the form, the firing, and the delete path.

## Sub-features

- The `Automations` button sits in the sidebar header directly below `New Session` and
  carries a badge: waiting approvals first, then unread runs.
- `/automations` opens in the main content pane. The sidebar stays; the page is not a
  full-screen overlay, and the session that was open stays mounted behind it.
- The page is one card in the main pane, the same Island card that a session and the
  Settings screens use. The header stays, and the list scrolls inside the card.
- The overview defaults to Table view and has a Grid/Table toggle, a search over name,
  prompt, Bot, and Project, and `Awaiting review` / `Paused` filters. Table rows show
  Name, Schedule, Bot, Project, Runs, Next run, the Enabled switch, and the row
  `Automation actions` menu (`Run now`, `Edit automation`, `Created from` when the
  Automation came from a chat, `Delete automation`). Cards show name, prompt, schedule,
  Bot, and Project. In Table view, Schedule hides below `md`, Bot and Runs below `sm`,
  and Project and Next run below `lg`; a paused row says `Paused`. A filtered-empty list
  says `No automations match these filters.` and offers `Clear filters`.
- The form takes an optional Name, Prompt, Bot, Project, Model and effort, Approval
  Policy, Output Mode (`Merged output` / `Isolated output`), and a rule (`daily` /
  `weekly` / `interval`). Model, effort, and policy say `Use the Bot default` when left
  alone.
- The Time Zone line names the zone the rule freezes, or says the rule follows this
  machine's clock when the setting is empty. A calendar rule keeps the zone it was
  written in.
- `Run now` fires immediately and leaves the scheduled time alone. With Isolated output,
  a run whose previous run is still active is skipped and the toast says
  `The previous run is still going, so this run was skipped.`
- The first run creates the sidebar folder: the name, and one count at the right edge. A
  run that waits for review replaces the count with its review badge. An Automation with
  no run has no folder. A run's row reads `YYYY-MM-DD HH:mm · <summary>`.
- The folder menu holds exactly one item, `Open automation`, which opens that row on
  `/automations` and marks it.
- Pausing keeps the configured time; re-enabling computes the next strictly future
  firing, so a pause never fires a backlog.
- Deleting asks first and names how many runs go with it. The run sessions go through
  the same Delete Session lifecycle as a session (subtree, memory state, inbox/outbox,
  timers, background work, Sandboxes); the API answers `{ deleted, deletedSessionIds }`.
  Any running run (or busy Side Session) refuses the whole delete with `SESSION_BUSY`
  before a session is removed, and the Automation stays. The chat it was created from
  stays.

## How to get to it (user POV)

Open the app and press `Automations` under `New Session`. Press `New automation`, fill the
Prompt, pick a Model, choose a rule, and press `Create`. The row appears in the overview and
the sidebar has no folder yet.

Open the row's `Automation actions` menu and choose `Run now`. The toast says the
Automation is running, a folder grows in the sidebar,
and the run appears inside it after a few seconds. Press the run row to read the notice
(`Automation fired`) and the answer beside it. Go back with `Automations`, or use the
folder's `Open automation`.

## Driving it with the scene

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario docs/verify-aify-zero/scenes/automations.json
# second terminal, after `[verify] ready`:
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature automations
```

The scene answers the title pass and one run. The driver asserts, in this order: the scene
holds no Automation, the sidebar button opens `/automations` with `New Session` still
there, the empty state shows, the form creates one with a Model and an `interval` rule,
the triggers read the labels a person picked rather than wire values, the Time Zone line
prints no raw setting, the row reaches the API, `Run now` leaves `dueAt` alone, the
sidebar gains its folder, the run settles with a `YYYY-MM-DD HH:mm · <summary>` title, the
badge counts it unread, the run shows its notice, the deep-linked row is the only one
marked, and the delete leaves both the Automation and its run unreadable through the API.

The same path as a headless case, on its own stack:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/automation.e2e.ts
```

## Gotchas

- A Bot with no default Model refuses an Automation that names none, with
  `AUTOMATION_MODEL_REQUIRED`. The form must state a Model for such a Bot; this is a 400
  with copy, not an internal error.
- A scene serves one pass: the fake provider consumes each rule once. Start a fresh scene
  for every drive, and stop the old one first.
- `Run now` does not move the next scheduled time. If `dueAt` changed, the streaming path
  ran instead of the manual one.
- Opening `/automations` does not cover the sidebar. If the sidebar is gone, the route
  took the overlay path that Settings uses.
- A run that waits for approval keeps the badge on the approval count, which wins over the
  unread count.
- Deleting an Automation while any of its runs is running answers `SESSION_BUSY` and
  changes nothing. Wait for the run to finish, then delete.
- The row a deep link names carries `aria-current="true"`. Assert the row, not a count:
  with one Automation a count proves nothing about which row is marked.
