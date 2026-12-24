# Bot Delegation

A Bot decides which other custom Bots its sessions may start as Delegated Bots. This file
covers the setting, not the run: the run has its own page.

## Sub-features

- The Delegation section is its own address: `/bots/<bot id>/settings/delegation`, reached
  from the Bot row menu (`Configure`) and the `Delegation` item in the settings list.
- The control is a three-way choice: `None`, `All`, `Selected`. A new Bot, and every Bot
  that existed before this feature, starts at `None`.
- The Bot itself is never offered. The list comes from the server, which answers the active
  Bots minus this one, so a Bot that delegates to nothing shows `No other Bots.`
- The choice is written on click and survives a reload. `Selected` keeps the checked ids in
  `bot.delegation.botIds`.

## How to get to it (user POV)

Right-click (or use the row menu of) a Bot in the sidebar and choose `Configure`. The
settings dialog opens on `General`. Choose `Delegation`.

Right: the section shows `None` selected for a fresh Bot. Choose `All`: the control shows
`All` selected, and a reload still shows `All`. Choose `Selected` on a roster with a single
Bot: `No other Bots.` appears, because the scene's Bot is the only one there.

## Driving it with the scene

The setting needs no model, so any script works; the headless case uses `slow-answer` only
because it opens the dialog over a live run:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

Selectors:

- Section entry: `getByRole("button", { name: "Delegation" })`.
- The chosen mode: `getByRole("radio", { name: "None", checked: true })` (likewise `All`,
  `Selected`).
- Empty roster: `getByText("No other Bots.")`.

Right for a full pass: `None` selected on arrival, `All` selected after the click, `All`
selected again after the reload, and `No other Bots.` on `Selected`.

The same path as a headless case:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/bot-delegation.e2e.ts
```

## Gotchas

- The settings dialog is modal and covers the transcript. A run behind it keeps going, but
  its text is not in the page until the dialog closes, so an assertion that the stream
  survived must read the session address, not the covered transcript.
- The control saves through `bot/update` and is disabled while it saves, so it shows the
  server's answer rather than an optimistic one. Wait for the request to finish before you
  reload, or the page can still hold the row it read before the click.
- A Bot cannot delegate to itself, and the section has no row that says so. The absence is
  the fact: a single-Bot scene has an empty roster.
