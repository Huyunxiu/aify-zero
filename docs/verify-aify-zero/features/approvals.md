# Approvals

The approval path decides whether a tool call runs, asks, or is refused. This file covers
the policy selector, the effect of each posture on a real tool call, and the card that the
code holds ready.

## Sub-features

- The Approval Policy control shows the current posture: `Read-only`, `Edit`, or
  `Full access`. Its menu lists the three as radio items.
- `Edit` applies file changes without asking. It is the default for a new session.
- `Read-only` refuses writes and commands. The refusal travels back to the model as a
  sentence, and the file does not change.
- `Full access` answers allow for every class, except a questionnaire.
- The approval card renders `Approve` and `Deny`, and `Approved` after approval. No posture
  asks for a built-in tool today, so a person cannot reach the card by picking one.
- The policy belongs to the session: it is copied at creation, then independent of the Bot.

## How to get to it (user POV)

Open a session. The policy button sits in the composer's toolbar and shows the current text
(`Edit` by default). Press it, then choose a posture from the menu.

Send a message that changes a file. Under `Edit` the change lands; the right panel's
`Changes` view lists it. Switch to `Read-only`, send the same message, and the call is
refused with `This session's approval policy refuses writes to disk.` The file does not
change.

## Driving it with the scene

The file-change pass runs on the `edit-then-answer` scene:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

Send `Update the second line in notes.md`. Open the right panel with the button at the top
right and choose `Changes`: it says `1 files changed`, and the tree holds `notes.md`.

Policy switch: `getByRole("button", { name: "Edit", exact: true })`, then the radio item
`getByRole("menuitemradio", { name: /^Read-only/u })`. Send the same message again. Right:
the refusal sentence appears, and `notes.md` inside the `projectDir` that
`.e2e/verify/current.json` names still holds `second line`.

Then set `Full access` and send again: the change lands, and no card appears.

The same path as a headless case:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/approval-policy.e2e.ts
```

## Gotchas

- No posture asks before a built-in tool (ADR 0024). A pass that waits for `Approve` waits
  for ever; the card is surface for the day a tier asks again.
- The selector item text starts with the posture name, and the menu also holds a heading.
  Match the `menuitemradio`, not a loose text.
- `Read-only` refuses with a sentence, not a card. The automated suite asserts the absence of
  `Approve` for exactly this reason.
- A run that nobody started (a timer, a schedule) uses the stored policy. The tier answers
  how often to ask, not whether a run may happen.
- The timer case in the automated suite waits a full minute: the timer minimum is a
  contract, and the scan loop adds a second.
