# Session lifecycle

A session is the unit a person opens, sends to, and deletes. This file covers the list
row, the transcript after one turn, and what a deleted session leaves behind.

## Sub-features

- New Session creates a row and opens its transcript.
- The first turn settles and the row takes its title from the run.
- Delete Session removes the row, returns the page to the empty state, and stays deleted
  after a reload.
- A deleted session is refused at every entry: the event stream, rename, approval policy,
  and a new Inbox Item.
- The server keeps the session's own project binding. A project id that the client sends
  again does not re-attach a session that has none.

## How to get to it (user POV)

Open the Sign-in Link. The sidebar holds `New Session` at the top. Press it, type in the
composer, press `Send`. The turn ends with `Finished` above the answer, and the row appears
in the sidebar with the title from the model.

Right-click the row and choose `Delete`. The dialog names the session. `Delete` in the
dialog removes it.

## Driving it with the scene

Automated, from a scene on the `session-delete` scenario:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario session-delete
# second terminal, after `[verify] ready`:
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
```

The driver asserts, in this order: the session row appears, one turn completes, the delete
dialog names the session, the page returns to `Start a session`, the row is gone after a
reload, the API list no longer holds the id, and `session/enqueueInboxItem` answers
`404 SESSION_NOT_FOUND`.

Manual path in the open browser:

- Composer: `getByRole("textbox", { name: "What would you like to know?" })`.
- Send: `getByRole("button", { name: "Send" })`.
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
  `Session two`. Other scenarios answer differently, so the row matcher fails.
- `updated_at` has one-second precision. Two sessions created in the same second give an
  unstable list order; wait 1100 ms between them when a reload must keep the order.
- The row appears only after the list query refreshes. Wait for the row, not for `Finished`
  alone.
- Deleting the session that the page shows also moves the page. A delete of some other row
  does not.
- The live API check needs the machine token from `.e2e/verify/current.json`; the browser cookie
  is not a Bearer token.
