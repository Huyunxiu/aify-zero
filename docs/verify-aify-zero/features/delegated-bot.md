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
<name>`).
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

## Driving it with the scene

The run needs `delegated-bot`:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario delegated-bot
```

The scene cannot know the target Bot id in advance. The file names it `TARGET_BOT_ID`, and
the case writes the real id into that rule before the page sends anything: the provider
reads the same rules array, and no request has happened yet. A person driving by hand does
the same with a Bot created through the Bot settings.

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
