# Subagent view

A subagent is a child run that reports back later. This file covers the delegation row, the
completion notice, and the read-only view of the child record.

## Sub-features

- A delegation row appears in the parent transcript while the child runs.
- The parent turn can finish before the child does.
- The child settlement writes an Inbox notice. The notice is a note block with the label
  `Subagent finished`, the name, and the report. It has no buttons.
- The idle parent wakes and answers from the notice, not from a second tool call.
- The read-only child record opens at `/sessions/<id>?subagent=<id>`. It is a `Subagent`
  tab panel beside the parent transcript, and it only reads.

## How to get to it (user POV)

Send `Start a subagent that finds the router` in a session. Right: the parent answer
`Started AGENT-1. It will report when it is done.` appears while the child still works. The
child settles, a `Subagent finished` block appears with the report
`The router is in apps/server/src/router.ts.`, and the parent answers
`AGENT-1 says the router is in apps/server/src/router.ts.`

The read-only view is a URL: take the session address and add `?subagent=<sessionId>`.

## Driving it with the scene

The delegation needs the `subagent` script, because the model must choose to delegate:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent
```

Selectors:

- Notice block: `getByText("Subagent finished")` and the report text below it.
- The parent transcript is the first `getByRole("log")` on the page.
- Read-only view: `getByRole("tabpanel", { name: "Subagent" })`. It must have width; a
  collapsed panel holds the text and shows nothing. Inside it,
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
- The notice block has no buttons. Do not look for a copy or regenerate control on it.
- The parent and the child ask the same fake provider with the same model. They differ only
  by the system prompt sentence `launched by a parent agent`; the automated case tells them
  apart by the request body.
- The two answers that `Stop` offers are not in this scene. They live in the agent tests and
  in `docs/testing/subagent-acceptance.md`.
