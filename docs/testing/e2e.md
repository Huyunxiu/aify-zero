# End-to-end tests

Read this page when you must prove that the whole stack still connects. Each case gets its
own scene: one browser and one real API process. The case tears the scene down when it ends.

The page covers the seams, not the logic:

| Seam                                   | How a case reaches it                                                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Browser ↔ local API                    | The case exchanges the login link that the server prints for a cookie. The page sends its own requests.                      |
| HTTP ↔ runner                          | The case sends one message. It waits until the runner completes the turn.                                                    |
| Runner ↔ sandbox                       | The model asks for one `edit-file`. The tool writes to the disk.                                                             |
| Disk ↔ review view                     | The session panel compares against the baseline. It lists the file that changed.                                             |
| Job registry ↔ inbox                   | A background command settles and writes one completion notice. The idle session then wakes up.                               |
| Timer ↔ inbox                          | A timer comes due and writes one inbox item. The idle session then wakes up.                                                 |
| Automations ↔ page and sidebar         | The page creates one by hand. `Run now` starts a run. The sidebar gains its folder. The run opens as a session.              |
| Notice ↔ transcript                    | The turn appears in the transcript as a notice block, not as a user bubble.                                                  |
| Outbox ↔ app channel                   | The case subscribes to the channel. After the run settles, the notice arrives. After the receipt, the state returns to zero. |
| Approval policy ↔ runner and interface | The policy that the session stores goes into the run. That policy decides if the card appears.                               |

The [fake provider](fake-provider.md) answers for the model side. It replaces the provider,
so these cases use no network, spend no money, and give the same result each time.

## Run

```bash
vp run e2e
```

The Storybook smoke tests have their own command because they start Storybook:

```bash
vp run e2e:storybook
```

It runs in CI after the other end-to-end cases. `vp run e2e` does not run it.
It checks the desktop update states, the filter-bar interactions, and every
story with a `play` function. A console or page error fails the run.

The first run installs the browser. macOS and Windows ship the library set with it. Linux
needs that set as separate packages, and installing them needs root:

| System  | Install command                                   |
| ------- | ------------------------------------------------- |
| macOS   | `vp exec playwright install chromium`             |
| Windows | `vp exec playwright install chromium`             |
| Linux   | `vp exec playwright install --with-deps chromium` |

Without root on Linux, put the browser in the repository and unpack the libraries beside
it. `apt-get` and `dpkg-deb` are Debian tools; another distribution uses its own package
manager:

```bash
PLAYWRIGHT_BROWSERS_PATH=$PWD/.e2e/browsers vp exec playwright install chromium
apt-get download <package>            # one call per package
dpkg-deb -x <package>.deb .e2e/sysroot
```

`vp exec playwright install-deps --dry-run` prints the package list. The e2e config and
verification scripts find `.e2e/browsers` and, on Linux, `.e2e/sysroot/usr/lib/x86_64-linux-gnu`
automatically in the current checkout or the main checkout. Run `vp run e2e` without extra
environment variables.

Both directories live under `.e2e/`, so neither enters the repository.

A warm run takes about 15 seconds. Most of that time is the Vite cold start.

### Chinese text needs a font

macOS and Windows bring a Chinese font and a colour emoji font. Linux may bring neither: a
small image often has DejaVu only, and DejaVu has no Chinese glyphs. There, each Chinese
character draws as one empty box, so a screenshot of the Chinese interface proves nothing.

On Linux without root, put the font in the user font directory. Fontconfig reads
`~/.local/share/fonts` by default. `apt-get` and `dpkg-deb` are Debian tools; another
distribution uses its own package manager:

```bash
apt-get download fonts-noto-cjk fonts-noto-color-emoji
dpkg-deb -x fonts-noto-cjk_*.deb /tmp/cjk
cp /tmp/cjk/usr/share/fonts/opentype/noto/*.ttc ~/.local/share/fonts/noto-cjk/
dpkg-deb -x fonts-noto-color-emoji_*.deb /tmp/emoji
cp /tmp/emoji/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf ~/.local/share/fonts/noto-emoji/
```

A browser reads this directory at start, so the image needs no `fc-cache`.

The interface asks for `"Geist Variable", sans-serif`. Geist comes from the workspace as a
webfont and draws the Latin text and the spaces. A Chinese character and an emoji fall to
`sans-serif`, and fontconfig picks the font that it installed.

Linux puts DejaVu before the colour emoji font, and DejaVu holds a few emoji glyphs in one
colour. A user rule binds the colour font to `sans-serif` first:

```xml
<!-- ~/.config/fontconfig/conf.d/70-noto-color-emoji.conf -->
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <alias binding="same">
    <family>sans-serif</family>
    <prefer><family>Noto Color Emoji</family></prefer>
  </alias>
</fontconfig>
```

There, a page that loads no webfont takes its space from the emoji face, which is wider. The
interface loads Geist, so its text does not change.

### Run one case

Put the **file path** after the task. The suite then runs only that file:

```bash
vp run e2e e2e/outbox.e2e.ts
```

A name (`outbox`) reports no error, but the whole suite runs. Do not put `--` between
the task and the path. Playwright removes the arguments after `--` from the test filters,
so `vp run e2e -- e2e/outbox.e2e.ts` also runs the whole suite. The long form is:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/outbox.e2e.ts
```

Both forms work when the Worker bundle is already built. `vp run e2e` builds it before
Playwright starts. The long form skips that build, so run `vp run @workspace/worker#build`
first on a clean checkout.

A UI change must pass its surface case before the Audit gate. The "Cases by surface"
table below is the starting point; the gate rule is in
[docs/agents/verification.md](../agents/verification.md).

### A scratch probe

A one-off script can import `e2e/harness.ts` and drive the stack without a spec file. Write it
with `async function main()` and `void main()`: `vp exec tsx` compiles to CommonJS, which
rejects a top-level `await`.

```bash
PLAYWRIGHT_BROWSERS_PATH=$PWD/.e2e/browsers \
LD_LIBRARY_PATH=$PWD/.e2e/sysroot/usr/lib/x86_64-linux-gnu \
vp exec tsx /tmp/probe.ts
```

When a probe writes acceptance evidence, compute every narrative field from the
captured observation, not from a string fixed at authoring time. Write each run to
a new directory, or archive the earlier evidence before clearing the output
directory. Record the checked commit in the report.

### The browser is installed elsewhere

The e2e config and verification scripts call `configurePlaywrightEnv()`. They use
`.e2e/browsers` when it exists in the current checkout, then in the main checkout of a
worktree. On Linux, they also add `.e2e/sysroot/usr/lib/x86_64-linux-gnu` to
`LD_LIBRARY_PATH` when it exists. An explicit `PLAYWRIGHT_BROWSERS_PATH` or
`LD_LIBRARY_PATH` value takes precedence; set it with the syntax of your shell (for example
`$env:PLAYWRIGHT_BROWSERS_PATH = "..."` in PowerShell).

Each operating system needs its own Chromium install. Do not copy one operating system's
browser files to another operating system. In a worktree, the search checks the worktree
first and then the main checkout, so a browser in the main checkout remains available when
the worktree is removed.

The browser locale is fixed to `en-US`. The application uses the i18n default for its own
language, because each case gets a new context and its `localStorage` is empty.

### CI shards and workers

The full Chromium suite runs in a four-job matrix. Each `End to end` job is a **shard**:
GitHub Actions starts a separate runner, and Playwright runs only that shard's share of
cases through `--shard=n/4`. Inside a runner, Playwright **workers** are test processes on
the same machine. CI keeps one worker per shard because each case starts its own Vite dev
server, API process, and browser; two workers per shard made the first page load time out.
Local runs also use one worker.

Each case still starts its own stack under a unique `.e2e/runs/` directory, so shards and
workers share no database, ports, or browser profile. The jobs restore
`~/.cache/ms-playwright` before installing Chromium, so a cache hit skips the browser
download; system dependencies still install through `--with-deps`.

## Cases by surface

Use these cases as a starting point for a change to one surface:

| Surface                                                     | Cases                                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Sign-in gate (refused stored token, ticket redemption)      | `sign-in-gate.e2e.ts`                                                                |
| Session panel collapse and layout                           | `session-panel-collapse.e2e.ts`                                                      |
| Trace View in the Session Panel                             | `trace-view.e2e.ts`                                                                  |
| Side Session (open, reload, redirect, promote)              | `side-session.e2e.ts`                                                                |
| Delegated Bot run (Activity view names the Bot)             | `delegation-run.e2e.ts`                                                              |
| Subagent view and approvals                                 | `subagent-view.e2e.ts`, `subagent-approval.e2e.ts`                                   |
| Outputs and interactive Artifacts                           | `artifacts-and-deliverables.e2e.ts`                                                  |
| Wave 2 Artifacts: pins, context, AI, offline, fileViewers   | `artifacts-wave2.e2e.ts`                                                             |
| External Open (Files View, Review View, Outputs, tree menu) | `external-open.e2e.ts`                                                               |
| Session list and sidebar                                    | `sidebar-collapse.e2e.ts`, `session-order.e2e.ts`                                    |
| Run Guard budgets, Continue, and subagent stop              | `run-guard.e2e.ts`                                                                   |
| Run Progress bar in Background Dock (short/long/model)      | `run-progress.e2e.ts`                                                                |
| Outbox notifications and hidden-page Read Mark              | `outbox.e2e.ts`, `outbox-hidden.e2e.ts`                                              |
| Transparency and local background images                    | `transparency.e2e.ts`                                                                |
| Bot delete (settings, sidebar, hidden Session)              | `bot-delete.e2e.ts`                                                                  |
| Bot and Settings addresses                                  | `bots-settings.e2e.ts`, `settings-focus.e2e.ts`, `settings-keepalive.e2e.ts`         |
| Remote Computer Worker and Computers settings               | `remote-computer-worker.e2e.ts`                                                      |
| Network Access and Pair Computer endpoint switching         | `network-access-pairing.e2e.ts`                                                      |
| Automation overview and list                                | `automation.e2e.ts`                                                                  |
| Plugin detail and plugin pages                              | `plugin-capabilities.e2e.ts`, `plugin-canvas.e2e.ts`, `plugin-canvas-session.e2e.ts` |
| Main flow (project, session, message, changes)              | `journey.e2e.ts`                                                                     |
| Composer model picker                                       | `model-select.e2e.ts`                                                                |
| Bot avatar                                                  | `bots-avatar.e2e.ts`                                                                 |
| Session panel context breakdown                             | `context-breakdown.e2e.ts`                                                           |
| Background job completion notice                            | `job-notice.e2e.ts`                                                                  |
| Timer and inbox                                             | `timer.e2e.ts`                                                                       |
| Storybook desktop update and filter bar                     | `storybook-desktop-update.e2e.ts`, `storybook-filter-bar.e2e.ts`                     |
| Storybook stories with a `play` function                    | `storybook-play-stories.e2e.ts`                                                      |

## What the cases do

### External Open (`external-open.e2e.ts`)

Two cases give the page a deterministic macOS desktop bridge before its scripts run.

1. Files View and Review View use the split button and tree context menu. The header targets
   the Workspace root directory, then the selected file; choosing an app persists per
   extension across a reload; an installer shows the blocked dropdown without a crash; the
   menu stays inside the viewport after asynchronous discovery near the bottom edge, moves
   keyboard focus with ArrowDown/Home/End, returns focus to the tree row on Escape, and
   reveals exact paths. Review View repeats the menu on a changed file.
2. Outputs prepares a Deliverable lazily: zero `prepareLocalOpen` requests before the click,
   one on the click, and the opened path ends with the named file under
   `/artifacts/open/<revision>/`.

### Main flow (`journey.e2e.ts`)

1. Open `/?token=…`. The sidebar appears on Bots. Select Projects; the project group shows `No projects`.
2. Create a project. Point the main directory at a temporary Git repository.
3. Hover the project row. Create a session in the project.
4. Type one message and send it.
5. The user message appears in the transcript.
6. A tool step appears (the line that starts with `Edit`).
7. The turn title becomes `Finished`. The answer text sits below it.
8. Click the entry at the top right. The session panel opens on the right. Select `Changes`.
9. The review view says `1 files changed`. The tree holds `notes.md`. Click it. The changed
   line appears on the right.

The sidebar state takes no part in the assertions: after a turn, it returns to `Idle`, not
`Done`. The only final state is the `Finished` in the page.

### Sign-in gate (`sign-in-gate.e2e.ts`)

1. The case gives the browser a stored Access Token that the server refuses.
2. The case opens a new Sign-in Link. The page probes with the stored Access Token. The
   server refuses it, and the page redeems the Sign-in Ticket in the address.
3. The sidebar appears. The address no longer carries the ticket.

The case proves that a refused stored Access Token does not make a working Sign-in Link
look expired.

### Bot delete (`bot-delete.e2e.ts`)

Four cases delete a Bot while its view or Session observer is mounted: from Bot
settings with and without an owned Session, and from the sidebar while an idle
Session or a draft Session is hidden behind Capabilities. After the delete
confirm, they assert that no `bot/get`, `session/getSession`, transcript, or
resource read carries a deleted Bot or Session id, and that there is no non-2xx
response, error Toast, console error, or page error.

Each case waits for the `bots.changed` `deleted` WebSocket frame, then for the
`bot/list` response that follows it, before it asserts a clean console. Do not
replace that synchronization with a fixed delay.

The request sequence is also an assertion: exactly 1 non-streaming title request and 2
streaming body requests (first the tool, then the answer). The title request and the main
turn run concurrently, so the case counts the requests and does not fix their order.

### Approval policy (`approval-policy.e2e.ts`)

Three cases, and each one proves one seam: the policy persists, the run reads the policy, and
the interface asks only if the policy says so.

1. Edit policy: send one message that makes the model change a file. The tool really runs.
   The file lands on the disk. The turn completes. No approval card appears.
2. Read-only policy: the same scene. The tool is refused. The turn still completes. Not one
   character of the file changes. No approval card appears.
3. Timer: the session stores the edit policy, and no person attends the run that the timer
   starts. Nothing tightens the policy, so the change lands and no card appears: a run that
   nobody started uses the policy that the session stores.

The third case waits a full minute (the timer minimum) and then waits for the scan loop to
wake the session. Its timeout is therefore longer than the timeout of the other cases.

The behavior matrix (four policies × five classes, the fold of host rules and hooks) does not
live here. That part belongs to the table-driven cases in `packages/agent/tests`. A hook,
an MCP annotation, a subagent, a fork, and compaction cannot reach this scene. Here, they
would only become false evidence.

### Two queued messages get one answer from one run (`batching.e2e.ts`)

The user queues two messages during one run. The runner takes them together on the next
claim and gives one answer.

The case must first make a window in which the run is not over. Without a quiet window, the
first message starts at once. The two later messages share one claim only if the user
selects `queue` while the first run still runs. The scene therefore uses the script
`slow-answer`: the first chunk waits 3 seconds, which is enough time to type two messages.

The assertions have two layers. The interface shows three user messages, two `Finished`,
and an empty queue. The fake provider side shows two streaming requests. The interface
alone proves only that the user sees one reply. Only the request count proves that one
model loop ran.

### Completion notice (`job-notice.e2e.ts`)

The scene `job-notice` makes the model ask for one background command. The command is
`sleep 5; echo done`. The command lives longer than the first turn, so:

1. A `Bash` line appears. The background job really starts.
2. The first turn completes and is still `Finished`.
3. The job settles. The notice lands in the inbox. The idle session wakes up.
4. The notice appears as a button with the label `Job finished`. Its dialog states the
   command and the final state `[status: completed, exit code: 0]`, and shows the inline
   `done` in a scrollable block.
5. The notice is not a user bubble: it gives no copy and no regenerate. Escape closes the
   dialog and returns focus to the notice.
6. The woken turn completes by itself. `Finished` becomes 2.

The case makes 3 streaming requests: the background command, the answer of the first turn,
and the answer of the woken turn. The non-streaming requests assert presence only: the
notice is itself a user turn, and the title generation asks once more for it. This case
does not prove if that request occurs.

### Subagent (`subagent.e2e.ts`)

The scene `subagent` makes the model start one delegation, and the child answers 1.5
seconds later. The parent and the child ask the same fake provider with the same model and
both stream, so the scene tells them apart by the request body: a subagent's system prompt
carries a sentence the parent's never does (`when.bodyContains`).

1. A `Subagent` row appears.
2. The first turn completes — `Finished` is 1 — and the report is nowhere on the page:
   the call returned while the child still worked.
3. The child settles. A notice block appears with `role="note"` and the label
   `Subagent finished`. It carries the report text; the settlement head stays out of the
   short row.
4. The short notice block has no buttons, like a job's short notice.
5. The idle session wakes and answers. `Finished` becomes 2, and the answer quotes the
   report, which came from the notice rather than from a second tool call.

The case makes 4 streaming requests: the delegation, the parent's answer, the child's
answer, and the woken turn's answer. It also asserts that exactly one request carries the
subagent prompt: the child ran on its own, not as a second call in the same turn.

The two answers that `Stop` offers are not here. They are covered by
`packages/agent/tests/runtime` and `packages/agent/tests/subagent/subagent-factory.test.ts`, and by the
manual pass in [subagent-acceptance.md](subagent-acceptance.md).

### Subagent approval (`subagent-approval.e2e.ts`)

The scene `subagent-approval` makes the parent delegate one call to a Tool of an MCP
server. Only an MCP Tool can ask for a decision: no built-in Tool asks under any policy.
The harness gives the Default Bot one stdio server (`e2e/fixtures/approval-mcp.mjs`) whose
Tool carries no annotation, and the Bot does not auto-approve, so the host asks before it
runs the Tool.

The case runs twice, once per colour scheme.

1. The parent's turn ends. A bar appears above the Background Dock with the child's name,
   the Tool as `guard · destroy`, and `Approve` and `Deny`.
2. The child's row says `Awaiting review`. No notice block exists: the child has not
   finished, and the parent must not read the question as a report.
3. The Tool input stays behind its `Input` control. Opened, it holds `record-1`, the exact
   argument the Tool will receive.
4. The Subagent chip in the dock names the waiting state: its accessible name carries
   `waiting for approval`, and the colour is not the only sign.
5. Approve in the bar. The child runs the Tool, reports, and the notice appears with the
   report. The bar disappears.
6. The woken turn answers, so the parent read the report.
7. The requests prove the child ran two turns of its own: the one that asked, and the one
   that executed the approved call.

Two more cases pin the two surfaces to one answer. One opens the child's record and clicks
Approve inside the view; the other clicks Approve in the bar while the view is open and
asserts that the view loses its own buttons. Without the second, the view would keep a live
Approve for a call that no longer waits.

The case budget is 120 seconds per case; each scene takes about 20 seconds.

### Trace View (`trace-view.e2e.ts`)

One finished run uses the default scene. The case sends one message that edits one file.

1. Open the Session Panel and add a new tab. The New tab page offers `Trace`.
2. Select `Trace`. The Trace View shows the `edit-file` span and its parent spans.
3. Select `Self` and the `Tools` filter. The `edit-file` span stays in the list.
4. Search for a value that matches no span. The page shows `No matching spans`. Select `Clear filters`.
5. Select the `edit-file` span. The inspector opens. The `Request` tab shows `Input`. The `Response` tab shows `Output`.

### Timer (`timer.e2e.ts`)

The scene `timer` makes the model set a 60-second follow-up and then stop. The case really
waits a full minute:

1. The first turn completes. `Finished` is 1. The session returns to idle.
2. When the timer comes due, the scan loop turns the timer into one row in the inbox. The
   idle session wakes up.
3. A notice block appears in the transcript (`role="note"`, label `Timer fired`). The body
   carries the note that the model wrote at that time.
4. The notice block has no buttons. It is not a user bubble.
5. The woken turn completes by itself. `Finished` becomes 2.

The scan interval drops to 1 second in e2e (`AIFY_TIMER_SCAN_MS`). Without it, the case can
wait two full cycles at worst, which exceeds the case limit. The 60-second minimum of the
timer does not change: that minimum is the contract, and the case should really wait.

The case makes 3 streaming requests: the timer, the answer of the first turn, and the answer
of the woken turn.

### Automation (`automation.e2e.ts`)

The scene `automation` answers the title pass and the run. The case proves the operator
path that the Schedule never had, and it never waits for a wall clock: `Run now` fires
through the same transaction as a scheduled firing, even before the Firing Window opens.

1. The `Automations` button under `New Session` opens the page in the main pane. The
   sidebar stays, so the session list is still there.
2. The Compact trigger editor selects Monthly, sets day 15, and opens a Firing Window with a
   start and an end in 2099. The model is stated because this Bot has no default model.
3. The case reads the created row from the API: the rule is monthly on day 15, and both
   window bounds are stored. The overview lists it, and it has no folder yet: `GET
/api/openapi/automations/folders` answers with zero entries.
4. `Run now` starts a run. The sidebar grows an `Automations` group, and the folder holds
   one run titled `YYYY-MM-DD HH:mm · <summary>`. When the case edits the Automation, the
   editable Overview shows the monthly rule and both window bounds again.
5. The run settles on its own, so the folder counts it unread; the case reads that count
   from the API. The folder expands, and the run opens as a session: the transcript holds
   the notice (`Automation fired`) and the answer the run produced.
6. The folder menu holds exactly one item, `Open automation`. The case reads the run
   session, so only that item can put the page back: the address then carries
   `automationId`.
7. The page marks the row the address names, and only that row: it carries
   `aria-current="true"`.
8. The page takes the main pane. The run stays mounted behind it: its notice is still in
   the page but not visible, and pressing its row again shows the transcript without a
   reload.

A run settles in a few seconds, so the case reads its status from the API and opens it
after it settles: this case is about reading a finished run. The live stream that a
dropped connection resumes is `session-reconnect.e2e.ts`'s subject.

The read in step 3 needs `Authorization: Bearer`: that path needs credentials like the
other endpoints.

### Outbox (`outbox.e2e.ts`)

The scene `outbox` has one answer, and that answer needs no tool: at the end of the run, it
has something to tell the user. This case differs from the others because it does not open
the page:

1. The case acts as the connection of the desktop main process. It connects to `/api/ws`
   and sends `outbox.subscribe`.
2. It opens a session through the API and sends one message. The runner completes the turn.
3. Two seconds after the run settles, the notice arrives. The body takes the last text of
   that turn, and the title is the session title.
4. The case sends the receipt back.
5. `GET /api/openapi/outbox/state` says: no row waits for delivery, one push occurred, and
   a connection waits.
6. Three more scan cycles give no second batch. One row pushes once.

The case does not open the page on purpose. The page marks the session as read as soon as
it receives `run.end`, and "someone looked" is exactly the reason not to show a
notification. The case must prove the opposite, so it acts as the person who does not look.

The desktop process does not run inside Playwright, so the case does steps 1, 3, and 4
itself. It speaks the same protocol (`@workspace/shared/ws-protocol`). When the protocol
changes, the case and the desktop fail together.

### Hidden window (`outbox-hidden.e2e.ts`)

The desktop close-window action only calls `hide()`. The page stays, and it still receives
`run.end`. This case covers the half that `outbox.e2e.ts` misses when it does not look at
the page:

1. The page creates a project, opens a session, and sends one message. The scene is
   `slow-answer`, and the first chunk waits three seconds.
2. Before the run settles, the case sets the document to hidden. Chromium gives this state
   when Electron hides a window.
3. After the turn settles, the notice still arrives, and the session is still `done`.
4. When the page is visible again, the page marks the session as read. The session becomes
   `idle`.

If the page marks as read while hidden, the dispatcher thinks that a person looked, and the
system notification never appears. The read mark therefore depends on a visible page, not
on a page that exists.

### Wave 2 Artifacts (`artifacts-wave2.e2e.ts`)

This file has five cases:

1. The case adds a pin comment to an element. The Composer keeps an existing draft, and the
   pending prefill does not send a message. The draft contains one untrusted-data wrapper
   after the case selects Replace. A sent pin stays sent after a reload.
2. The case fills an input in an Artifact. The live context update reaches the API after the
   interaction. The next fake-model turn reads the value from the prompt.
3. The trusted host asks for AI consent. The case confirms that the dialog is outside the
   sandbox, denies one call, allows one call, revokes the grant, and denies the next call.
4. The case exports the default `.html` file and opens it at `file://` with the browser
   offline. The React counter changes from 0 to 1, and the page makes no HTTP request.
5. A fixture `ui.fileViewers` plugin reads a `.slides.md` file through `/__file` in Outputs
   and Files View. The operator switches between the plugin and the built-in preview.

## Inspect a scene

By default, a successful case cleans its temporary scene. A failed case keeps its scene:

```text
.e2e/
├── results/                 # Playwright 的 trace 与截图
└── runs/<时间戳>/
    ├── logs/api.log         # API 进程的 stdout，登录链接与启动恢复都在里面
    ├── logs/web.log         # Vite 的 stdout
    ├── db/app.db            # 这一场用的数据库
    └── project/             # 临时仓库与改过的文件
```

To open a trace, run `vp exec playwright show-trace .e2e/results/<case>/trace.zip`.

To inspect the logs, the database, the temporary repository, the screenshots, and the trace
of a successful case, set `E2E_KEEP_ARTIFACTS=1`:

```bash
E2E_KEEP_ARTIFACTS=1 vp run e2e
```

The scene of a successful case also stays in `.e2e/runs/<timestamp>/`, and the trace and
the screenshots stay in `.e2e/results/`. Without this variable, a successful case still
cleans its scene. A trace and screenshots still exist only after a failure.

## How it is built

`e2e/harness.ts` does this on every run:

- It makes a temporary directory, a temporary SQLite database, and a temporary `HOME`, so
  it does not touch your `~/.aify-zero`.
- `git init` plus one commit gives the review view a baseline.
- It starts the fake provider (inside the test process), the API child process, and the Vite
  dev server. The system picks every port.
- It writes the provider into the settings with a Bearer token. It uses the public
  interface and does not write the database.

The cases use only what a user can see: text, button names, and file content. The class
names and the DOM structure of the page are outside the assertions.

## Three traps

1. **The address bar does not reflect the route.** `app.tsx` uses an in-memory history, so
   `page.goto("/sessions/x")` lands only on `/sessions`. To change the page, click. When
   the panel is collapsed, its content is `inert`. The buttons inside do not respond until
   you click the entry to expand the panel. A click waits until the timeout.
2. **`Start a session`, `Working`, `Finished`, and `Approve` are hard-coded English.** They
   do not change in Chinese either. If they enter i18n one day, the assertions fail. They
   should fail: change the assertions then.
3. **The `toolCall` of the fake provider only proves that the client parses it back into
   the same tool call.** The protocol-level test
   (`packages/agent/tests/testing/tool-call.test.ts`) proves that. It does not prove that
   the fake provider has the same shape as a real provider. Only a record and replay
   (`replay`) finds that drift.

## Add a case

The `e2e/` directory holds one file per case; this page describes the seams, not the list.
To add an approval path (`write-file`, an MCP tool):

1. Add a scene in `packages/agent/scenarios/`. Use `toolCall` to request the tool that asks
   for approval.
2. Add a `*.e2e.ts` in `e2e/`. Use `startStack({ scenario: "..." })` to change the script,
   and continue the assertions after the click on `Approve`.
3. For an MCP Tool, call `addDefaultBotMcpServer` from the harness with a stdio script.
   The Tool must carry no annotation: a `readOnlyHint` makes the host allow it, and the
   case proves nothing. See `e2e/fixtures/approval-mcp.mjs`.
4. The case budget is still 120 seconds, and the case still does not retry.

End-to-end does not enter `vp run ready`. That command runs in the seconds before a commit.
End-to-end takes three minutes. Mix the two, and both break.

A changed browser surface still needs its browser case on CI. The Capabilities Page plugin
UI (`packages/ui/src/blocks/capabilities/**`, `routes/_shell/capabilities/**`) has its own
conditional job `Capabilities E2E` in `.github/workflows/ci-capabilities.yml`. It runs
`vp run e2e e2e/plugin-capabilities.e2e.ts` only on pull requests that touch those paths.
A local `vp exec tsx docs/verify-aify-zero/scripts/drive-plugins.ts` drives the same
journey as a repeatable acceptance helper.
