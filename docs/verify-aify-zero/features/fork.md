# Fork

A fork is a session that starts from one turn of another session. The turn must be a finished
answer, and it stays in the session that owns it. The fork holds one row and one pointer to
that turn (ADR 0049).

## Sub-features

- The control is the split icon in the action row of an answer, beside `Copy to clipboard`.
- A fork writes one session row and no turn. The row names the source session and the turn it
  starts at.
- A branch read follows the pointer into the session that owns each turn. A compaction in the
  source reaches the fork through the read, so a fork of a long session does not replay
  history that the source already compacted.
- The fork takes the Bot, the project and the approval policy of the source, so a project or
  Bot filter shows it beside the source.
- A fork does not write into the source, and the source does not write into the fork. The
  source keeps its own record.
- A soft-deleted source keeps its turns, so the fork stays readable (ADR 0022).
- A fork of a fork is a chain of pointers, and a read walks each link.

## How to get to it (user POV)

Open a session with a finished answer. Put the pointer on the answer: the action row appears
under the answer. Press the split icon. The app opens a new session titled
`Fork: <source title>`, and its history ends at the answer you pressed.

The fork is a normal session from that point: send a message, rename it, or delete it. The
source does not change.

Delete the source session after the fork. The fork still reads, because a delete removes the
inbox items, the timers and the outbox items, and it keeps the turns.

Press the split icon of the new fork. A chain of two pointers reads back to the first answer.

## The refusals

The fork has four refusals of its own. A session that does not exist answers
`SESSION_NOT_FOUND` before them. The app shows each sentence in the language of the app, in a
toast:

| Code                          | Sentence                                                       | A person meets it when                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NOTHING_TO_FORK`             | There is nothing to fork in this chat yet.                     | The chat holds no turn. The control needs an answer, so an API call meets this, not the app.                                                           |
| `TURN_NOT_FOUND`              | The requested turn was not found in this chat.                 | The named turn is not on the branch. An API call with a turn id that the branch does not hold meets it.                                                |
| `TURN_NOT_FORKABLE`           | This turn cannot start a fork. Only a finished answer can.     | The answer still streams, or the turn waits in `wait_review`. The control draws as soon as the answer has text, so a press during a stream meets this. |
| `FORK_WOULD_CUT_PENDING_WORK` | This turn cuts a background unit whose report is not here yet. | You started a subagent or a background job before the answer you pressed, and its report has not come back yet.                                        |

The table quotes the sentence a person sees, from the language catalog. Three of the four
server error-map sentences are shorter; `FORK_WOULD_CUT_PENDING_WORK` is word for word the
same.

A finished answer ends `done`, `interrupted`, `aborted` or `error`. A Run Guard
`interrupted` answer is a fork point and keeps its reason and detail. A turn that is
`streaming` or `wait_review` is not a fork point.

## Driving it by hand

The feature map names `artifacts-and-deliverables` as the successful path, and
`e2e/artifacts-and-deliverables.e2e.ts` presses Fork. The slow-answer manual path below also
works. Two refusals need a particular script, and the recipes below name them. The path:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

Send any message. The fake provider answers `Got the first message.` after three seconds,
then the stream closes. Wait for the end of the answer, then press the split icon. Right: a
session titled `Fork: <source title>` opens, and it holds the turns up to that answer.

For `FORK_WOULD_CUT_PENDING_WORK`, use a scene that starts a background job, such as
`job-notice`: it runs `sleep 5` in the background. Press the split icon of the answer that
came after the job started. Set the Approval Policy to `Full access` before sending, or press
`Allow once` on the command card. The job sleeps five seconds, so press at once. The toast
names the cut.

For `TURN_NOT_FORKABLE`, press the split icon while the answer still streams. The window is
the time between the first text and the end of the stream. This is a timing check, not a
stable scene: press at once, and start again if the turn has already finished.

The automated checks:

- `packages/server/tests/session-fork-composition.test.ts` runs one real fork through the
  runner and the real store.
- `packages/ui/tests/assistant-message-fork.test.tsx` holds the accessible name, so
  `getByRole("button", { name: "Fork", exact: true })` finds the control. A loose `/fork/iu`
  matches the sidebar row of a fork too, because the title starts with `Fork:`.
- `e2e/artifacts-and-deliverables.e2e.ts` presses Fork on a finished answer and checks the
  fork in the browser.

## Two rules that need a careful scene

Two rules have server code and unit tests. One needs a script that can hold the turn open; the
other needs a press before a report arrives.

- **A fork while the turn waits in `wait_review`.** The rule is live and drivable: it is the
  same `TURN_NOT_FORKABLE` check that a streaming answer meets. The default `Edit` policy asks
  before a built-in tool outside the fast path, for example `bash`, so a scene can wait on an
  approval card. That turn holds a tool call and no answer text, so the fork control is not
  there to press. A questionnaire also asks; the repository's questionnaire script, inline in
  `e2e/composer.e2e.ts`, puts its question before any answer text, so no scene draws a
  pressable control there.
- **A fork that cuts a subagent report.** `cutsPendingWork` reads the start and the report of
  a unit as one predicate, and it does not read the kind of unit. Two scripts reach it. The
  `subagent-stop` script holds the child's first chunk for 25 s while the parent answer
  settles at once, so a pass can press the icon in that window and meets
  `FORK_WOULD_CUT_PENDING_WORK`. The `job-notice` script meets the same refusal through a
  background job, whose report also arrives after the press. Set `Full access` before
  `job-notice` so the job starts without a command card.

## Gotchas

- The control draws as soon as the answer has text, not when the turn ends. A press during
  the stream is a refusal, not a broken button.
- A turn that waits in `wait_review` draws the same control, and a press there is a refusal
  too. The one questionnaire script keeps its question before any answer text, so no scene
  draws a pressable control in that state.
- The fork keeps the approval policy of the source: what the source lets pass does not ask
  again in the fork.
- The title is always `Fork: <source title>`, so two forks of one session share a title.
- Do not look for copied turns in the fork. The fork writes no turn, and a branch read walks
  the pointer.
- A press that comes before a unit's report stays refused after the report arrives. The press
  cuts the branch at the answer, and the notice comes after it. Fork the answer that follows
  the notice.
- Both branches can be driven: `job-notice` for a background job, `subagent-stop` for a
  subagent. The subagent refusal is asserted in
  `packages/server/tests/session-fork-composition.test.ts`; the `job-notice` branch has no
  automated case yet.
