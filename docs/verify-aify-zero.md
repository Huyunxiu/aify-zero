# Verify Aify Zero

Use this page for an acceptance pass, a product regression check, or before merging a change
to a user-facing surface.

One live scene, one feature map, one place for proof. The automated suites prove parts; this
guide proves the running app, through the surface a person touches.

The primary surface is the web app: a React shell in a browser against the real API server.
Secondary surfaces are the desktop shell (the same web build inside Electron) and the API
(`/api/rpc/...`, `/health`). This guide drives the web app.

The desktop shell uses a separate launch path: it loads `aify-app://app/` and exposes
`window.aifyDesktop`. Use the shared helper in
`docs/verify-aify-zero/scripts/desktop-scene.ts` and the recipe in
[Desktop acceptance](development/desktop-acceptance.md).

This file is the entry point that `/setup-verify` reads. The name `docs/verify-<app>.md` is
the detection rule; keep it.

## Launch

From the repository root:

```bash
CI=true vp install --frozen-lockfile
vp run doctor                       # native packages and the Playwright browser
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

The scene helper starts, and holds, all of this:

- a temporary `HOME`, database, and project under `.e2e/runs/<stamp>/`;
- one fake provider process, chosen by `--scenario`;
- the real API process on a free port;
- the Vite dev server on a free port;
- one seeded provider `Fake` with the models the scenario names (`fake-fast` unless the
  scenario names another).

Wait for this line. It is the readiness signal:

```
[verify] ready
```

The helper also writes `.e2e/verify/current.json` and prints four facts:

```
[verify] scenario=<name>
[verify] runDir=<...>/.e2e/runs/<stamp>
[verify] login=http://127.0.0.1:<web-port>/?ticket=<ticket>
[verify] api=http://127.0.0.1:<port>
```

Open `login` in a browser to sign in. The link exchanges its ticket for the device's Access Token;
a ticket buys one exchange and expires after ten minutes, so an old link from a terminal or from
`current.json` is usually spent. Mint a fresh one for the recorded scene:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts link
```

It prints the new link and writes it into `current.json`. `drive.ts` mints its own link, so an
automated pass never depends on the recorded one.

The API prints its own link at startup as `[auth] sign in:`, and the scene spends that ticket while
it seeds. Read the printed line as a record of the shape the server prints; `login` is the entry
point. A standalone server prints the same shape and nobody spends it first.

A git worktree has no `.e2e/` directory, and Chromium needs the browser cache and the
unpacked libraries. Run the driver from the main checkout, or point both variables at it:

```bash
PLAYWRIGHT_BROWSERS_PATH=<main-checkout>/.e2e/browsers \
LD_LIBRARY_PATH=<main-checkout>/.e2e/sysroot/usr/lib/x86_64-linux-gnu \
npx tsx <driver>.mts
```

The scene itself still runs from the worktree, so its runs and evidence land beside that
branch.

The scene sets `AIFY_DATA_DIR` and `HOME` for the processes it starts, so it never reads or
writes the real `~/.aify-zero` data. Exporting the variable in the shell does not change that:
the scene overwrites it, and the value a pass needs is in `current.json`.

### Scenarios

One scene keeps one script for its whole life. Pick the script that the feature needs.

| Scenario                     | What the fake model does                                                        | Feature that needs it |
| ---------------------------- | ------------------------------------------------------------------------------- | --------------------- |
| `edit-then-answer`           | edits `notes.md`, then answers                                                  | approvals, settings   |
| `session-delete`             | titles the first two sessions `Session one` and `Session two`                   | session lifecycle     |
| `slow-answer`                | waits 3 s before the first chunk                                                | composer and queue    |
| `subagent`                   | starts one delegation, reports 1.5 s later                                      | subagent view         |
| `subagent-continuation`      | delegates, then answers a queued sentence in a second run                       | subagent continuation |
| `job-notice`                 | runs `sleep 5; echo done` in the background                                     | background jobs       |
| `timer`                      | sets a 60 s follow-up                                                           | timers                |
| `artifacts-and-deliverables` | presents static Outputs and an interactive React Artifact                       | Artifacts             |
| `artifact-workbench`         | presents a gallery and a Markdown report, then edits the report and presents v2 | Artifacts             |
| `artifact-v2-html`           | presents a static HTML Deliverable, then edits its CSS and presents v2          | Artifacts             |

The scripts live in `packages/agent/scenarios/`. `--scenario` names one there without
`.json`. A value that is an absolute path, holds `/`, or ends in `.json` is read from disk as
a path, from the current directory, so a one-off script can live in `/tmp`.

A feature whose scene needs a different shape from the shared scripts keeps its own file
under `docs/verify-aify-zero/scenes/` and passes that path, for example
`--scenario docs/verify-aify-zero/scenes/side-session.json`. The feature map names the path
it needs.

A quick fact about the driver: a Sign-in Link buys one exchange. When a pass fails and is
started again on the same scene, run `scene.ts link` for a new link; the printed one is
spent. Start a clean scene with `--fresh` (it stops the recorded scene first) when a
previous scene still holds a different fake-provider script.

The table names the scripts the mapped features need; the directory holds more.

API-only features use the same guide through their own helper. The first is
[Plugin local-link](features/plugin-local-link.md):
`vp exec tsx docs/verify-aify-zero/scripts/plugin-local-link.ts` starts its own stack with
the scene named in the feature map, drives the public `plugin/*` RPC routes, and writes
evidence under `.e2e/verify/evidence/`. It does not need `scene.ts` or a browser.

## Doctor

```bash
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

It reads `.e2e/verify/current.json` and checks, in this order:

1. the recorded scene process is alive;
2. `GET /health` with the recorded token answers `200`;
3. `POST /api/rpc/lang` with no token answers `401` (`/health` answers anyone, because the
   shell probes an origin before it holds a token);
4. the web origin answers `200`;
5. the Sign-in Link's page answers `200`. A spent or expired ticket answers `200` too, so this
   proves the page, not the ticket. Open a new link from `scene.ts link` when a pass runs long;
6. `.e2e/verify/evidence/` is writable.

Any failure exits non-zero with the log path. Run the doctor after every failure, before
blaming the app: a dead scene, a spent link, or a wrong port explains most red passes. The
doctor is read-only, so it cannot tell a live ticket from a spent one.

## Drive

Automated feature pass:

```bash
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
```

It needs the scene that the feature names (`session-delete` for this one) and stops with the
exact `scene.ts` command when the scene runs another script. It drives headless Chromium,
writes one screenshot per state, and checks the persisted side effect through the API.

A scene serves one pass. A passed pass spends the scene too: the fake provider consumes each
rule in its script once, so a second drive against the same scene answers
`fake provider: the scenario ran out of rules`. The driver mints its own Sign-in Link, so the
ten-minute ticket does not limit it; the script does. Start a new scene for every drive. A
failed pass also leaves the session it made behind, and the driver then refuses the scene:
stop it and start a new one.

Manual pass: open the Sign-in Link and follow the feature file. Each file holds four
sections: sub-features, how to get there as a person, how to drive it, and gotchas.

A feature that needs more than one fake-provider script brings its own helper: a recorded
scene serves one script, so no single scene reaches such a feature. The helper starts one
stack per case, writes its own evidence, and needs no `scene.ts` state. The feature file names
its cases and the exact command. The runtime extension protocol is the first one:
`docs/verify-aify-zero/scripts/extension-protocol.ts`, with the workbench check in
`docs/verify-aify-zero/scripts/storybook-check.ts`. Run Guard also starts its own stacks:
`docs/verify-aify-zero/scripts/run-guard.ts`.

Feature files live in `docs/verify-aify-zero/features/`. Start at [features/README.md](verify-aify-zero/features/README.md).

Stable selectors, shared by both passes:

| Surface           | Selector                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Composer          | `getByRole("textbox", { name: "What would you like to know?" })`                                                         |
| Send              | `getByRole("button", { name: "Send", exact: true })`; while generating a non-empty draft, `Queue` and `Steer` replace it |
| Stop              | `getByRole("button", { name: "Stop", exact: true })` (`Stop options` is beside it)                                       |
| New Session       | `getByText("New Session", { exact: true })`                                                                              |
| Session row       | `getByRole("button", { name: /<title>/ })`                                                                               |
| Delete menu       | `getByRole("menuitem", { name: "Delete" })`                                                                              |
| Empty state       | `getByText("Start a session", { exact: true })`                                                                          |
| Settled turn      | `[data-slot="assistant-message"][data-turn-status="done"]`                                                               |
| Step-chain header | `getByRole("button", { name: /^Worked for / })`; only when the turn ran steps                                            |
| Surfaced subagent | `[data-slot="surfaced-subagent"]`                                                                                        |
| Approval policy   | `getByRole("button", { name: "Edit", exact: true })`                                                                     |
| Model picker      | `getByRole("combobox").filter({ hasText: "<model id>" })`; it has no name of its own                                     |

## Evidence

Proof goes to `.e2e/verify/evidence/<stamp>/`:

- one PNG per named state (`01-home.png`, `03-settled.png`, `05-deleted.png`, ...);
- `drive.log`: every step, the session id, and the API check result;
- `console.log`: the browser console errors and page errors of the pass.

A screenshot proves what a person saw. A pass also needs the side effect: the file on disk,
the reload that keeps the row gone, the API that refuses the deleted id. Name both in the
issue that asked for the change.

A proof must also be able to fail: name the observation that changes when the behavior
disappears. A probe whose pass and fail look the same proves nothing.

Scene logs stay in `.e2e/runs/<stamp>/logs/api.log` and `web.log`. A failed scene keeps them
automatically. The scene's data directory is `.e2e/runs/<stamp>/data`; it holds the request
bodies behind the digests a step records, under `sessions/<id>/requests/<sha256>`.

## Cleanup

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts stop
```

The helper signals the recorded process; the scene stops its API, web, and fake provider
children, and keeps `.e2e/runs/<stamp>` for evidence. It removes `.e2e/verify/current.json` only
after the process is gone.

- Stop the recorded pid only. Never kill by process name: the Vite child belongs to the
  scene, and another checkout can hold a dev server too.
- Never delete `.e2e/verify/evidence/`.
- A stale state file with a dead pid is removed by `stop` on the next call.

## Isolation

Two scenes can run at once: the helper takes free ports and keeps one `HOME`, database, and
project per scene. The helper records only the newest scene in `.e2e/verify/current.json`, so an
automated pass drives one scene at a time. For a second scene, copy `current.json` aside and
point the script at it, or run the two passes one after the other.

## Adding a feature

Add a file under `docs/verify-aify-zero/features/` with the four sections and one row in the index. Name the
scenario and the automated check when one exists. An entry that no longer opens is a doc
bug: fix it or delete it.

When a live pass finds a broken behavior, report it as a product regression. Do not edit the
guide to hide it, and do not edit product code from this guide.
