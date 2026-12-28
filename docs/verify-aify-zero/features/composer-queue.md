# Composer and queue

The composer is where a person writes, attaches, queues, and stops. This file covers the
states a change to the send path can break.

## Sub-features

- Send one message. The Send button is disabled when the draft is empty (no text and no
  attachment) or when the session has no model.
- Attach an image with `+` → `Add photos or files`; the hidden input's name is `Upload files`.
  The attachment shows as a thumbnail; `Remove` takes it back before send.
- While a turn is submitted or streaming and the draft holds text, a `Steer` | `Queue` pair
  replaces `Send`. Each button sends the draft at once with its delivery mode. `Steer` is
  the default unless this browser stored `Queue`; the choice is one `localStorage` key, so
  it covers every session in that browser. `Queue` sends the message to wait. There is no
  second `Send` click.
- The Inbox dock sits above the composer and lists what waits under a `<n> pending` title.
  It offers `Send now` and `Remove`, and `Clear all` once two items wait.
- `Stop` ends the reply. A queued item stays queued.
- A Run Guard stop shows the interrupted notice and a `Continue` button in a bar above the
  composer. Continue drains waiting Inbox Items when they exist, or starts a fresh run from
  the settled history. The Queue button is not a substitute for Continue.
- A questionnaire can replace the composer. `Submit answers` sends the answers.

## How to get to it (user POV)

Open any session. The composer sits at the bottom with the placeholder
`What would you like to know?`. Type, then press `Send`.

While an answer streams, type: the `Steer` | `Queue` pair replaces `Send` while the draft
holds text. Press `Queue` to send a message to the queue; repeat for the second message. They
wait in the dock above the composer under `2 pending`. Press `Stop`; the dock keeps both.
Press `Send now`; the run continues with the queued text.

## Driving it with the scene

The run must last long enough to type into it, so start the scene with `slow-answer`: its
first chunk waits three seconds.

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

Manual path:

- Composer: `getByRole("textbox", { name: "What would you like to know?" })`.
- Send: `getByRole("button", { name: "Send", exact: true })`.
- Queue mode: `getByRole("button", { name: "Queue", exact: true })` sends the draft to the
  queue. `Send` is not present while the turn is active.
- Continue after Run Guard: `getByRole("button", { name: "Continue", exact: true })` in
  en-US, or `getByRole("button", { name: "继续运行", exact: true })` in zh-CN.
- Stop: `getByRole("button", { name: "Stop", exact: true })`. The button carries
  `aria-label="Stop"` and no text, so a text match finds nothing. `Stop options` sits beside
  it, so a loose name match finds two buttons.
- Attachment: `getByLabel("Upload files")`, then `getByRole("button", { name: "Remove" })`.
- Dock: `getByText("2 pending", { exact: true })`, then
  `getByRole("button", { name: "Send now" })`.
- Questionnaire: `getByRole("button", { name: "Submit answers" })`.

Right for a queue pass: two rows labelled `Waiting` under `2 pending` while the stream runs;
after `Stop` the pending rows stay and the stopped turn carries
`data-turn-status="aborted"`, showing the header `Stopped` only if no answer text arrived;
after `Send now` exactly one turn is settled (`data-turn-status="done"`) with
`Got both messages.` (a plain answer draws no step-chain header); the queue is empty; the
transcript holds each user message once.

The same path as headless cases, each on its own scene:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/composer.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/batching.e2e.ts
```

## Gotchas

- `edit-then-answer` finishes in under a second. The queue control never appears; use
  `slow-answer`.
- The `Steer` | `Queue` pair appears while the turn is submitted or streaming and the draft
  holds text. Type the first message, send it, then type again: the pair returns with text.
- `Queue` is the send button in queue mode. Do not click `Queue` and then look for `Send`.
  `Send` is a case-insensitive substring of `Send now`, the dock action that sends a queued
  row at once; add `exact: true`.
- The browser is fresh for each Playwright launch, so the interface language is the i18n
  default `en-US`. A signed-in human browser can be Chinese, and then the selectors that come
  from i18n fail: `Send`, `Queue`, `2 pending`, `Send now`, `Clear all`, `Waiting`,
  `Continue`. The composer's name, `Upload files`, `Remove`, `Stop`, and `Submit answers`
  are hardcoded English and still match.
