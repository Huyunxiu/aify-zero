# Composer and queue

The composer is where a person writes, attaches, queues, and stops. This file covers the
states a change to the send path can break.

## Sub-features

- Send one message. The Send button is disabled until the text is not empty.
- Attach an image with `Upload files`. The attachment shows as a thumbnail; `Remove` takes
  it back before send.
- Queue mode while a run streams: the mode button names `Queue`, and the send button becomes
  `Send as queued message`.
- The Inbox dock lists what waits. It offers `Send now`, `Remove`, and a clear action.
- `Stop` ends the reply. A queued item stays queued.
- A questionnaire can replace the composer. `Submit answers` sends the answers.

## How to get to it (user POV)

Open any session. The composer sits at the bottom with the placeholder
`What would you like to know?`. Type, then press `Send`.

While an answer streams, a mode control appears beside Send. Choose `Queue`, then send two
messages. They wait in the dock under the composer. Press `Stop`; the dock keeps both.
Press `Send now`; the run continues with the queued text.

## Driving it with the scene

The run must last long enough to type into it, so start the scene with `slow-answer`: its
first chunk waits three seconds.

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

Manual path:

- Composer: `getByRole("textbox", { name: "What would you like to know?" })`.
- Send: `getByRole("button", { name: "Send" })`.
- Queue mode: `getByRole("button", { name: "Queue", exact: true })`, then
  `getByRole("button", { name: "Send as queued message" })`.
- Stop: `getByRole("button", { name: "Stop" })`. The button carries `aria-label="Stop"` and
  no text, so a text match finds nothing.
- Attachment: `getByLabel("Upload files")`, then `getByRole("button", { name: "Remove" })`.
- Dock: `getByText` on the dock title, then `getByRole("button", { name: "Send now" })`.
- Questionnaire: `getByRole("button", { name: "Submit answers" })`.

Right for a queue pass: two queued rows while the stream runs; one `Finished` after
`Send now`; the queue empty; the transcript holds the user messages once each.

The same path as headless cases, each on its own scene:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/composer.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/batching.e2e.ts
```

## Gotchas

- `edit-then-answer` finishes in under a second. The queue control never appears; use
  `slow-answer`.
- The control appears only while the run streams. Type the first message, send it, and wait
  for the streaming state before reaching for `Queue`.
- Queue mode changes the send button's name. A selector that holds `Send` fails while the
  mode is on.
- The browser is fresh for each Playwright launch, so the interface language is the i18n
  default `en-US`. A signed-in human browser can be Chinese, and then every text selector in
  this file fails.
