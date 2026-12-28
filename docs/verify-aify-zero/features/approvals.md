# Approvals

The approval path decides whether a tool call runs, asks, or is refused. This file covers the
policy selector, the four postures, the four actions on the card, the Approval Judge under
`auto`, and the **Allow Rules** a person grants from the card.

## Sub-features

- The Approval Policy control shows the current posture: `Read-only`, `Edit`, `Auto`, or
  `Full access`. Its menu lists the four as radio items. `Edit` is the default for a new
  session.
- `Read-only` refuses writes and commands. The refusal travels back to the model as a
  sentence, and the file does not change.
- `Edit` runs a workspace-contained `write-file` or `edit-file` without asking. It asks before
  a shell command (`bash`, `powershell`), `delete-file`, a write outside the workspace or into
  `.git`, `web-fetch`, a Bot or Automation mutation, and a non-read-only MCP tool.
  A matching **Allow Rule** lets a call pass without a question. An MCP server with
  `autoApprove` also lets its non-read-only tools pass.
- `Auto` runs the same fast path, host auto-approval, and a matching **Allow Rule** without
  asking, and sends every other call to the **Approval Judge**. The Judge allows the call, or
  refuses it with one sentence; the sentence returns to the Assistant so it can pick a safer
  call without asking the person.
- The Judge fails closed. Three consecutive refusals or six total refusals in one turn, a
  timeout (30 s), an unreadable answer, or a judge error stop the turn at `wait_review`, and
  the card shows why. The Judge model is set in `Settings`; with no setting it is the
  session's active model.
- `Full access` answers allow for every class, except a questionnaire. It draws no card, also
  for a shell command.
- The card offers four actions: approve once; always allow this exact command or action in
  this session; always allow the same in the attached Project, or in the Bot when the session
  has no Project; and deny with optional guidance. The guidance on a deny travels to the
  Assistant.
- A session Allow Rule persists across a restart. A Subagent approval writes its rule onto the
  parent session. A Fork and a Side Session copy the rules at creation and stay independent
  after that.
- Project and Bot Allow Rules are not copied into a session. They stay live and load for each
  run.
- An `Allow Rules (N)` control sits beside the policy button when the session holds at least
  one rule. It lists the rules and removes one.
- A command Allow Rule names one exact command and the absolute directory it runs in. A
  different flag, a different directory, or the other shell tool does not match. A tool rule
  for `bash` or `powershell` trusts all shell in its scope; the card never offers it, and only
  the rule API adds it.
- The policy and Session Allow Rules belong to the session. Project and Bot Allow Rules stay
  in their own scope.

## How to get to it (user POV)

First create a project: `New project`, name it, and point its path at the `projectDir` that
`.e2e/verify/current.json` names. Then open a session in that project (hover the project and
press `New session in this project`). Without the project the session has no working
directory, and the edit cannot land.

The policy button sits in the composer's toolbar and shows the current text (`Edit` by
default). Press it, then choose a posture from the menu.

The card appears when a call asks. Under `Edit`, a shell command asks. The card names the
command and the directory it runs in, and offers the four actions.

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
  as `getByRole("menuitemradio", { name: /^Read-only/u })`. The menu must list `Read-only`,
  `Edit`, `Auto`, and `Full access`.
- Send `Update the second line in notes.md`.
- Under `Edit` the write lands and no card appears. The right panel's `Changes` view says
  `1 files changed` (press the `Files` button at the top right, then choose `Changes` on the
  New-tab page), and `notes.md` in `projectDir` holds `second line edited`.
- Under `Read-only` the refusal sentence appears and the file still holds `second line`.

### A shell command asks, and the card grants a rule

The `edit-then-answer` script edits a file, and a workspace edit never asks. A shell command
does ask, so this pass needs a script that runs one: the `job-notice` scene runs
`sleep 5; echo done` in the background.

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario job-notice
```

- Keep the policy at `Edit`, create the project and the session, and send a sentence that asks
  for the background command.
- The card appears with `Allow once`, `Always allow this command in this session`, `Always
allow this command in this Project` (or `… in this Bot` when there is no Project), and the
  deny field `No, tell the agent what to do`. It shows the command and `Runs in: <directory>`.
- Press the session action. The card leaves the page, and the Allow Rules control appears
  beside the policy button: a bare count, whose accessible name reads `Allow Rules (1)`.
- Open it. The popover lists one rule: the exact command and the directory. It is not
  `All bash` or `All powershell`, never one combined label.
- Read the session back through the API: the session row holds
  `"allowRules":[{"kind":"command","tool":"bash","command":"sleep 5; echo done","cwd":"<projectDir>"}]`.

### `Auto` without a judge rule fails closed

The shared scripts hold no Approval Judge rule, so under `Auto` the provider answers the
Judge with something the judge cannot read, and the turn stops. The call must reach the
Judge: a workspace edit answers on the Fast Path and never asks, so this pass needs a shell
command.

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario job-notice
```

- Choose `Auto` before the first message, then send a sentence that asks for the background
  command.
- The card shows the notice `Auto approval judge unavailable: Approval Judge returned an
unreadable response.`, still offers the four actions, and the session ends in `wait_review`.
- To drive an allow or a refusal, pass a one-off script with a rule whose body contains
  `automated security Approval Judge` and whose answer is
  `{"decision":"allow","reason":"<sentence>"}` or `{"decision":"deny",…}`. The scene reads a
  path: `--scenario /tmp/<file>.json`.

The same path as a headless case, for the postures and the file writes:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/approval-policy.e2e.ts
```

## Evidence

A pass needs both halves, and both must be able to fail:

- the screenshot of the state (`03-policy-menu.png`, `10-approval-card.png`,
  `12-allow-rules-popover.png`, `14-auto-card.png`);
- the side effect: `notes.md` on disk, the `Changes` view, and the `allowRules` array that the
  API returns for the session.

A posture screenshot whose menu holds three items is a stale build. A rule that reads
`All bash` on a `bash` call where the card offered those four actions is the wrong rule. A `wait_review` that shows no notice is a lost
reason.

## Gotchas

- A second send in one scene cannot reach the tool: the fake provider's rules are spent. The
  turn retries five times, about thirty seconds of backoff, then ends in an error. Restart
  the scene per posture.
- `Read-only` refuses with a sentence, not a card. The automated suite asserts the absence of
  an approval card for exactly this reason.
- `Edit` asks for a shell command, so a pass that expects no card after a shell call waits for
  ever. Read the card's four actions instead.
- The selector item text starts with the posture name, and the menu also holds a heading.
  Match the `menuitemradio`, not a loose text.
- A run that nobody started (a timer, a schedule) uses the stored policy. The tier answers
  how often to ask, not whether a run may happen.
- The timer case in the automated suite waits a full minute: the timer minimum is a
  contract, and the scan loop adds a second.
- No Playwright case drives the card's four actions, `Auto`, or the `Allow Rules` control yet.
  Drive those by hand, and name the evidence above.
