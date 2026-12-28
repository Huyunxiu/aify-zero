# Session lifecycle

A session is the unit a person opens, sends to, and deletes. This file covers the list
row, the transcript after one turn, and what a deleted session leaves behind.

## Sub-features

- New Session opens a draft transcript. The server row appears after the first send.
- The first turn settles and the row takes its title from the run.
- Delete Session removes the row, returns the page to the empty state, and stays deleted
  after a reload.
- A deleted session is refused at every entry: the event stream, rename, approval policy,
  a new Inbox Item, and the Run Guard Continue action.
- The server keeps the session's own project binding. A project id that the client sends
  again does not re-attach a session that has none.

## How to get to it (user POV)

Open the Sign-in Link. The sidebar holds `New Session` at the top. Press it, type in the
composer, press `Send`. The answer appears, and the row appears in the sidebar with the title
from the model. A plain answer draws no step-chain header; a turn that ran steps adds
`Worked for <duration>` above the answer.

Right-click the row and choose `Delete`; the item is disabled while the session still runs,
so wait for the row to leave `Running`. An `Interrupted` row can be deleted. The dialog title
is `Delete session`. `Delete` in the dialog removes it.

## Driving it with the scene

Automated, from a scene on the `session-delete` scenario:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario session-delete
# second terminal, after `[verify] ready`:
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
```

The driver asserts, in this order: the scene holds no session, one turn settles, the session
row appears, the delete dialog opens, the page returns to `Start a session`, the row is gone
after a reload, `session/enqueueInboxItem` answers `404 SESSION_NOT_FOUND` for the deleted
id, and the API list no longer holds it.

The driver mints its own Sign-in Link, so the ten-minute ticket does not limit it. It needs a
fresh scene: a failed pass leaves its session behind, so stop the scene and start a new one
before the next run.

Manual path in the open browser:

- Composer: `getByRole("textbox", { name: "What would you like to know?" })`.
- Send: `getByRole("button", { name: "Send", exact: true })`.
- Session row: `getByRole("button", { name: /<title>/ })`. The same title also sits in the
  transcript header, so `getByText(title)` finds the header first and the right-click lands
  on an element without a menu.
- Context menu: `getByRole("menuitem", { name: "Delete" })`.
- Confirmation: `getByText("Delete session", { exact: true })`, then
  `getByRole("button", { name: "Delete", exact: true })`.
- Empty state: `getByText("Start a session", { exact: true })`.

The same path as a headless case, on its own scene:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/session-delete.e2e.ts
```

## Gotchas

- The `session-delete` scenario titles the first session `Session one` and the second
  `Session two`. `session-order` uses the same two titles; other scenarios answer differently,
  so the row matcher fails.
- `updated_at` is second-granular for a new row. Two sessions created in the same second sort
  by id, not by creation order; wait 1100 ms between them when a reload must keep that order.
- The row appears only after the list query refreshes. Wait for the row, not for a settled
  turn alone.
- A Run Guard stop leaves the row `Interrupted`; reading the session does not change it to
  `Idle`. Continue it to run again, or delete the row.
- One scene serves one pass. A failed pass leaves its session, and the driver then refuses the
  scene; stop it and start a new one.
- Deleting the session that the page shows also moves the page. A delete of some other row
  does not.
- The live API check needs the machine token from `.e2e/verify/current.json`; the browser cookie
  is not a Bearer token.
