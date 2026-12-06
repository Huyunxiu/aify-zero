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
- The approval card renders `Approve` and `Deny`. It leaves the page as soon as it is
  answered, so a person never sees it in an answered state. No posture asks before a change,
  and the questionnaire is the one built-in call that every posture stops at; it draws its
  own body, not the card.
- The policy belongs to the session: it is copied at creation, then independent of the Bot.

## How to get to it (user POV)

First create a project: `New project`, name it, and point its path at the `projectDir` that
`.e2e/verify/current.json` names. Then open a session in that project (hover the project and
press `New session in this project`). Without the project the session has no working
directory, and the edit cannot land.

The policy button sits in the composer's toolbar and shows the current text (`Edit` by
default). Press it, then choose a posture from the menu.

Send `Update the second line in notes.md`. Under `Edit` the change lands; the right panel's
`Changes` view lists it. For `Read-only`, use a new scene, because the fake provider spends
each rule once and a second send in the same scene never reaches the tool.

## Driving it with the scene

One posture needs one scene. The fake provider spends each rule once, so a second send in the
same scene meets an exhausted script: the turn shows `Working` while it retries five times,
about thirty seconds of backoff, then ends in an error. No tool call runs, and no refusal
sentence appears.

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

Open the scene, create the project that points at `projectDir`, start a session in it, then:

- Policy button: `getByRole("button", { name: "Edit", exact: true })`, then a radio item such
  as `getByRole("menuitemradio", { name: /^Read-only/u })`.
- Send `Update the second line in notes.md`.
- Right panel: the button at the top right opens it; choose `Changes`. It says
  `1 files changed`, and the tree holds `notes.md`.
- Under `Edit`, `notes.md` in `projectDir` holds `second line edited`.
- Under `Read-only`, the refusal sentence appears and the file still holds `second line`.

For the next posture, run `scene.ts stop`, start a new scene, and create the project again.
`Full access` lets the change land and draws no card, like `Edit`.

The same path as a headless case:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/approval-policy.e2e.ts
```

## Gotchas

- No posture asks before a change (ADR 0024). The questionnaire is the exception: every
  posture stops there, and it draws its own body. A pass that waits for `Approve` waits for
  ever; the card is surface for the day a tier asks again.
- The selector item text starts with the posture name, and the menu also holds a heading.
  Match the `menuitemradio`, not a loose text.
- `Read-only` refuses with a sentence, not a card. The automated suite asserts the absence of
  `Approve` for exactly this reason.
- A second send in one scene cannot reach the tool: the fake provider's rules are spent. The
  turn retries five times, about thirty seconds of backoff, then ends in an error. Restart
  the scene per posture.
- A run that nobody started (a timer, a schedule) uses the stored policy. The tier answers
  how often to ask, not whether a run may happen.
- The timer case in the automated suite waits a full minute: the timer minimum is a
  contract, and the scan loop adds a second.
