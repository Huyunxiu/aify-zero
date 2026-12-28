# Outbox

Outbox sends one delivery when a non-subagent Run returns control to the Operator:
`done` with visible text, `wait_review`, `interrupted`, or `error`. The desktop shell is the
only subscriber. A visible page controls the Read Mark.

## Sub-features

- `done` sends the last visible assistant text. Silent `done`, canceled Runs, and Subagents
  write no Outbox Item.
- `wait_review` sends an approval or questionnaire request. Approving or answering the same
  turn lets the next settlement send another delivery.
- `interrupted` sends a Run Guard notice with reason `loop`, `budget`, or `step_fuse`.
- `error` sends the failure message. An early startup failure sends an item with no turn id.
- The desktop shell formats each kind in the active language and sends `outbox.ack` only after
  the OS confirms the notification. A click opens the session.
- A page marks a session read only while the page is visible and the session is not Covered.
  The read mark expires pending Outbox Items for all four statuses and changes only `done` to
  `idle`.

## How to get to it (user POV)

On the desktop shell, allow **Electron** in the operating-system notification settings; see
`docs/development/desktop-and-api.md`. Start a Run and hide the window before it settles
(`Cmd+W` on macOS). Read the localized title and body. Click the notification to open the
session. Switch between English and 中文 to check both dictionaries.

In a browser, the page receives `run.end` but does not subscribe to Outbox. A hidden page
leaves the session `done` and its pending item available. When the page becomes visible again,
the read mark expires pending items and, for `done`, changes the session to `idle`.

## Driving it with the guide helper

There is no `drive.ts` feature entry for Outbox. These cases start their own real API, fake
provider, and browser or WebSocket subscriber. Run them from the repository root:

```bash
vp run e2e e2e/outbox.e2e.ts
vp run e2e e2e/outbox-hidden.e2e.ts
vp run e2e e2e/run-guard.e2e.ts
```

`e2e/outbox.e2e.ts` acts as the desktop subscriber. It covers `done` delivery and ack,
`wait_review` → approval → second `done` delivery on the same turn, and a background `error`
delivery. `e2e/outbox-hidden.e2e.ts` keeps the page hidden during settlement, checks the
delivery, then checks the read mark when the page becomes visible. `e2e/run-guard.e2e.ts`
checks the adjacent Run Guard interface.

## Gotchas

- `e2e/outbox.e2e.ts` does not launch Electron. It uses the same protocol as the desktop
  main process. The real OS notification permission, display, and click path still need a
  desktop manual pass.
- The committed Outbox E2E cases cover `done`, `wait_review`, and `error`. They do not drive
  an `interrupted` Run; use `e2e/run-guard.e2e.ts` and the Run Guard cases for that surface.
- `e2e/outbox-hidden.e2e.ts` uses the `slow-answer` scenario. The page must stay hidden until
  the Run settles. `document.visibilityState` is the browser stand-in, not an Electron
  `hide()` proof.
- The `wait_review` case uses the `outbox-deliveries` scenario. That scenario repeats the
  `done` delivery on the same `turn_id` after approval. Do not replace it with a scenario
  that ends the turn before approval.
- `listOutboxCandidates` needs the session status to match the item kind. A read mark expires
  pending items for all four statuses but changes only `done` to `idle`. Hydration, send, and
  reconnect errors do not count as a visible Run settlement.
- Delivery starts after the two-second race margin. Use the E2E timeouts; do not replace them
  with a short sleep.
