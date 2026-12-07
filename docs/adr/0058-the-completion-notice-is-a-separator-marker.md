# The completion notice is a separator marker

A completion notice is a `User Turn` that the model did not write. The record drew it as a
full-width muted card: a title, then the model-facing text, and up to 2 KB of output. The
card took a whole row for a low-frequency event and pushed the conversation aside.

Three marker candidates were built and compared in the development page
(`?noticeDemo=1|2|3`):

- **Compact**: a `default` marker on one line. It is the densest form, and a long notice
  hides its command behind a summary.
- **Header**: a `border` marker that reads like a Step header, with a command and a
  trailing action. It is the closest to the existing Step rhythm, and it is heavier than
  the event deserves.
- **Separator**: a centered `separator` marker with a line on each side. It is the
  quietest form, and it keeps the record's reading order.

## Decision

- **The separator marker is the notice.** A short notice is a static `note`. A long notice
  is a button that opens a dialog with the full text and the terminal state.
- **The row shows a human summary.** A job shows its command, a subagent shows the first
  line of its report, and a timer shows the sentence it was written as. The machine head
  stays in the dialog.
- **A job output is its own block.** The dialog keeps the output in a monospace block with
  its line breaks, and the block scrolls on its own.
- **The dialog follows the input.** A pointer open may animate. A keyboard open and a
  reader who asks for less motion get the dialog at once.
- **The text format has one home.** `packages/agent-client/src/notice.ts` builds and reads
  the notice heads. The producer and the interface call it, so a status word in a report or
  a note cannot replace the real status.

## Considered options

- **Compact.** It fits the most notices in the least space. A long notice then hides the
  command that identifies it, and a reader cannot tell two jobs apart without opening both.
- **Header.** It matches the Step header and gives the command a natural place. It adds a
  border and a trailing action to every notice, which is more chrome than the event needs.
- **Keep the card.** It is the most explicit surface. It takes a full row for every notice
  and separates the notice from the assistant text that surrounds it.
- **Let the row decide the dialog.** A short notice has nothing more to show. Opening a
  dialog for it would be an action with no result.

## Consequences

- `SystemNotice` draws one marker for every source, and `NoticeIcon` gives the status its
  icon. The demo's separator variant draws the production component, so the two cannot
  drift.
- `NOTICE_INLINE_MAX_CHARS` is the one boundary between a static note and a dialog.
- `readNoticeStatus` reads the status from the source's own head. A job status must follow
  `finished`, and a timer status is `fired` whatever its note quotes.
- The demo page keeps its copy in `apps/web/src/demo/notice-demo-copy.ts`, so a production
  build does not carry the demo's words.
- Tests live in `packages/ui/tests/system-notice.test.tsx` and
  `packages/agent-client/tests/notice.test.ts`.
