# Subagent view

A subagent is a child run that reports back later. This file covers the delegation row, the
completion notice, and the read-only view of the child record.

## Sub-features

- A surfaced `Subagent` card appears under the collapsed step chain while the child runs.
  Opening the chain turns it into a step row.
- The parent turn can finish before the child does.
- The child settlement writes an Inbox notice. A done notice is a note block with the label
  `Subagent finished` and the report. The settlement head stays in the long form. A Run Guard
  stop uses the label `Subagent stopped` (`子代理已拦停`), the localized guard reason, and the
  report; the kernel guard summary stays hidden. A notice longer than one row is a button
  that opens the localized text in a dialog. A short notice has no buttons.
- The idle parent wakes and answers from the notice, not from a second tool call.
- The child record opens at `/sessions/<id>?subagent=<child id>`. It is a tab panel beside the
  parent transcript. It has no composer of its own, but it does answer a held approval that
  belongs to the child, with the same actions as the bar. The tab takes the delegation's
  description
  (`Find the router`); `Subagent` is the fallback when no call names the child.

## How to get to it (user POV)

Send `Start a subagent that finds the router` in a session. Right: the parent answer
`Started AGENT-1. It will report when it is done.` appears while the child still works. The
child settles, a `Subagent finished` block appears with the report
`The router is in apps/server/src/router.ts.`, and the parent answers
`AGENT-1 says the router is in apps/server/src/router.ts.`

When the child stops on budget or a loop, the notice says `Subagent stopped` instead. It shows
the localized Run Guard reason and the child report. In zh-CN it shows `子代理已拦停` and the
localized reason, with no English kernel summary or detail.

Press the surfaced `Subagent` card under the collapsed chain. The address gains
`&subagent=<child id>`, and the panel is named for the delegation (`Find the router`). A
`?subagent=<own id>` address opens the same session's own record and names the panel
`Subagent`; that is the shape the headless view case uses.

## Driving it with the scene

The delegation needs the `subagent` script, because the model must choose to delegate:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent
```

Selectors:

- Notice block: `getByRole("note", { name: "Subagent finished" })` and the report text in it.
- Surfaced card: `[data-slot="surfaced-subagent"]`, name `Subagent` followed by the task.
- The parent transcript is the first `getByRole("log")` on the page.
- Read-only view: `getByRole("tabpanel", { name: "Find the router" })` for the card's link.
  It must have width; a collapsed panel holds the text and shows nothing. Inside it,
  `[data-slot="message-scroller-viewport"]` must have height, and its text holds the child
  answer.
- The parent log still holds the parent message, and it stays first.

Right for a full pass: one `Subagent finished` block, no buttons on it, the report text
present once, the parent answer after the notice, and the read-only panel drawing the child
record.

The same path as headless cases:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent-view.e2e.ts
```

## Gotchas

- The child answer streams slowly on purpose (1.5 s first chunk). A pass that checks the
  parent answer first can still be inside that window; that is the correct state, not a
  stall.
- A short notice block has no buttons. Do not look for a copy or regenerate control on
  it. A report that does not fit one row opens in a dialog.
- A stopped child uses `Subagent stopped` / `子代理已拦停`, not `Subagent finished`. The
  persisted notice text still carries the kernel marker for the parent model; the UI hides it.
- The parent and the child ask the same fake provider with the same model. They differ only
  by the system prompt sentence `launched by a parent agent`; the automated case tells them
  apart by the request body.
- The two answers that `Stop` offers are not in this scene. They live in the agent tests and
  in `docs/testing/subagent-acceptance.md`.
