# Delegated Bot run

A parent session starts a custom Bot as a Subagent. This file covers the run and the
surfaces that name the Bot; the setting that authorizes it has its own page.

## Sub-features

- The parent Assistant calls `create-subagent` with `bot_id`, and the child runs with the
  target Bot's instructions, model and tool groups.
- The child keeps `bot_id` equal to the parent session's Bot while `delegate_bot_id` holds
  the target Bot, so the child stays in the parent Bot's tree.
- The parent's surfaces name the target Bot: the surfaced card, the Background Dock row, the
  Activity view row, the Subagent view tab, and the Completion Notice (`delegated Bot
<name>`). A Run Guard stop changes the notice to `Subagent stopped` (`子代理已拦停`) and
  shows the localized guard reason and report; the interrupted notice does not name the
  `delegated Bot` role.
- The child session never enters the sidebar: the session list holds `kind = "main"` only.
- The child cannot delegate again, cannot ask the questionnaire, and does not name its own
  session. Its Approval Policy is the stricter of the parent session and the target Bot, its
  sandbox is never weaker than the parent's. An `ask` passes through, so a person can answer
  it; the child never answers for itself.

## How to get to it (user POV)

Give a Bot a second Bot to delegate to (`Delegation` → `Selected`, or `All`), then send
`Ask the reviewer which file holds the answer` in a session of the first Bot.

Right: a surfaced card named for the target Bot appears under the collapsed chain, the
parent answers `Reviewer answered in notes.md.`, the dock counts `1 subagent`, and a
`Subagent finished` block names `delegated Bot Reviewer`. The sidebar still lists the parent
session alone, and the child answer is readable from the card.

When the target Bot stops on a Run Guard budget or loop, the notice says `Subagent stopped`,
shows the localized guard reason and the child report, and does not show the `delegated Bot`
role. The card and dock still name the target Bot.

## Driving it with the scene

The run needs `delegated-bot`:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario delegated-bot
```

The scene file names the target Bot as `TARGET_BOT_ID`. The headless case changes the
in-memory rules before the first request. A scene that already started keeps its copy of the
rules. For a manual pass, copy the scenario JSON, replace `TARGET_BOT_ID` with the real Bot
id, and start `scene.ts` with that file:
`--scenario <your-file>.json`.

Selectors:

- Surfaced card: `[data-slot="surfaced-subagent"]`; it holds the target Bot's name and its
  accessible name holds the same string.
- Dock: `getByRole("button", { name: "1 subagent" })`; its popover content
  (`[data-slot="popover-content"]`) holds the row named for the Bot.
- Activity view: `getByRole("button", { name: "Open in panel" })` then
  `getByRole("tabpanel", { name: "Activity" })`.
- Subagent view: click the card, then the tab whose name holds the Bot's name.
- Notice: `getByRole("note", { name: "Subagent finished" })`, text `delegated Bot <name>`.
- Sidebar fact: `session/listSessions` returns main sessions only, while the dock already
  counts one subagent.

Right for a full pass: the card, the dock row, the Activity row, the Subagent tab and the
notice all name the Bot, and the session list holds no child.

The same path as a headless case:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/delegation-run.e2e.ts
```

On a busy machine run one scene at a time (`--workers=1`); two scenes at once make the slow
child look like a stall.

## Gotchas

- The catalog section `### Delegatable Bots` only appears when the Bot has an authorized
  Bot. With `None`, `create-subagent` has no `bot_id` to offer and the run is a built-in
  Subagent instead.
- The parent's first answer can appear while the child still runs. That is the point of the
  turn-based flow, not a stall.
- Dropping the delegated role from `describeSubagentRole` turns the notice assertion red and
  nothing else, because the card and the dock read the Bot from their own field. Use that as
  the probe when the scene's naming assertions are in doubt.
- A Run Guard stopped child uses `Subagent stopped` / `子代理已拦停`. The role name is absent
  from that interrupted notice because the visible copy is the localized guard summary.
