# Computers

A Computer is the execution environment where a Session or Automation runs. This file
covers the built-in Local Computer, standalone pure Workers connected over Reverse
WebSocket (`/api/worker-ws`), Brain-hosted one-line install scripts, the Settings →
Computers management page, Bot/Project/Session/Automation target resolution, Isolation
Tiers, and computer-scoped Bot Allow Rules.

## Sub-features

- Built-in Local Computer (`id = "local"`) is provisioned at startup, reports the host OS,
  architecture, shells, and supported Isolation Tiers, and cannot be deleted.
- Settings → `Computers` (`/settings/computers`) lists every registered Computer with live
  status (`online`, `offline`, `version_mismatch`), OS/arch, detected shells, supported
  Isolation Tiers, last-seen time, pairing wizard (10-minute single-use Pairing Code with
  copyable `install.sh`, `install.ps1`, and `aify worker join` commands), per-Computer
  `env` editor, default Isolation Tier selector, Computer Token revocation, and deletion
  with active-session guards (`COMPUTER_BUSY`).
- Settings → `Computers` → `Network Access` shows the permanent `Brain ID`, the Access Mode
  (`Local only`, `LAN`, `Public`), and the honest loopback warning with one-click
  `Enable LAN Access`. LAN access locks a persistent fixed port, listens on `0.0.0.0`,
  and advertises `_aify-brain._tcp.local` over mDNS.
- The `Pair Computer` dialog keeps one Pairing Code and live-updates `install.sh`,
  `install.ps1`, `aify worker join`, and the pairing QR deep link when the Operator selects
  another Reachable Endpoint or types a custom `http://` / `https://` origin.
- Pure-Worker distribution routes (`/api/worker/pair`, `/api/worker/bundle`,
  `/api/worker/bundle.sha256`, `/api/worker/install.sh`, `/api/worker/install.ps1`) serve
  the single-file Node 22 Worker bundle and verify its SHA-256 digest without requiring an
  Operator Access Token.
- Bot settings have no `defaultProjectId` or `workspaceDirOverride`. `Tools & Runtime` has
  `Default Computer` and `Isolation Tier` (`Inherit Computer default`, `Direct`,
  `OS Isolation`, `Container`); `Container` shows `Container image`.
- Every Project binds to one Computer, and `(computerId, primaryDir)` is unique. The Project
  dialog shows `Computer` when more than one Computer exists.
- A Session locks its `computerId` at creation: attached Project's Computer, explicit choice
  on a project-less draft, Bot default Computer, then Local Computer. A project-less draft
  Composer shows the Computer picker when more than one Computer exists.
- An Automation uses the same formula. Its Overview shows a Computer picker under the
  Project picker only while the Project is `No project` and more than one Computer exists.
- Bot-scoped command and path Allow Rules carry `computerId`; a rule granted on one Computer
  does not match another.
- Offline Computers and unsupported Isolation Tiers fail closed with
  `COMPUTER_UNAVAILABLE` or `ISOLATION_TIER_UNSUPPORTED`; they never fall back to Local
  Computer or `direct`.
- Container Sandbox Physical Ids persist in `session_sandbox_handle` and are released on
  Delete Session.

## How to get to it (user POV)

Open the Sign-in Link and go to `Settings` → `Computers`. Confirm the Network Access section
shows the permanent `Brain ID`. When the Brain shows `Local only`, click `Enable LAN Access`
or use the same button inside `Pair Computer`. Confirm the badge changes to `LAN`, the
warning disappears, and the fixed port stays the same after a restart.

Click `Pair Computer`, generate a 10-minute single-use Pairing Code, and run the copied
`aify worker join` (or `install.sh` / `install.ps1`) command on a target machine. Switch the
Brain address list between candidate Reachable Endpoints or choose `Custom address...`;
confirm the three commands and the QR deep link update without minting another Pairing Code.
Confirm the Remote Computer appears `Online` with its OS, shells, and Isolation Tiers,
configure its default Isolation Tier or `env`, and test revoking its Computer Token or
deleting it when idle.

Create a Project: when two or more Computers exist, `Computer` sits above `Directory`.
Create a Session in a remote Project: run tools and inspect `Files`, `Changes`, and
`Terminal` views against the remote workspace. Stop the Worker and verify that sending a
new message fails closed with `COMPUTER_UNAVAILABLE`.

Open `Automations` → `New automation`: with `No project`, a Computer picker sits next to
the Project picker; selecting a Project hides the Computer picker.

## Driving it with the scene

Use `remote-worker-journey` or `edit-then-answer`:

```bash
vp run e2e e2e/remote-computer-worker.e2e.ts
```

Network Access and pairing endpoint switching use the `slow-answer` scene:

```bash
vp run e2e e2e/network-access-pairing.e2e.ts
```

For the built server, signed health challenge, real mDNS multicast, restart persistence, and
three install commands, run the live verification script after a build:

```bash
vp run -r build
vp exec tsx docs/verify-aify-zero/scripts/brain-access.ts
```

The script starts a fresh server and Chromium, writes `report.json`, logs, and screenshots
under `.e2e/verify/brain-access/<stamp>/`, and exits non-zero on failure. Pass `--out <dir>`
to choose the output directory. The mDNS check needs UDP multicast port `5353`.

API read-back uses the machine token in `.e2e/verify/current.json` with `Bearer` auth:

- `POST /api/rpc/computer/list` returns `computers` with Local Computer first.
- `POST /api/rpc/computer/createPairingCode` mints a 10-minute single-use Pairing Code and
  returns `installShCommand`, `installPs1Command`, and `cliCommand`.
- `POST /api/rpc/computer/revokeToken` clears the stored token hash and drops any live
  `/api/worker-ws` connection immediately.
- `POST /api/rpc/computer/get` and `POST /api/rpc/computer/delete` take `computerId`.
- `POST /api/rpc/computer/delete` with `computerId: "local"` answers
  `CANNOT_DELETE_LOCAL_COMPUTER`, and deleting a Computer with an active session answers
  `COMPUTER_BUSY`.
- `POST /api/rpc/project/list` shows each Project's `computerId`;
  `POST /api/rpc/session/getSession` shows a locked Session's `computerId`;
  `POST /api/rpc/automation/get` shows an Automation's `computerId` (`null` when a Project
  owns it).

Before a container Isolation Tier check, start the Apple container service as described in
[`docs/development/environment.md`](../../development/environment.md#container-isolation-tier).

Automated checks: `docs/verify-aify-zero/scripts/brain-access.ts`,
`e2e/remote-computer-worker.e2e.ts`,
`e2e/network-access-pairing.e2e.ts`,
`packages/worker/tests/worker-sandbox-contract.test.ts`,
`packages/server/tests/computer-worker-ws.test.ts`,
`packages/server/tests/computer-domain.test.ts`,
`packages/server/tests/brain-identity-access.test.ts`,
`packages/server/tests/web-dist.test.ts`,
`packages/server/tests/session-sandbox.test.ts`, and
`packages/agent/tests/approval/computer-allow-rule.test.ts`.

## Gotchas

- `vp install`, `vp run verify:changed`, `vp run ready`, and `vp run e2e` build
  `@workspace/worker` before tests run. A direct `vp test` or a development
  `/api/worker/bundle` read needs `vp run @workspace/worker#build` first.
- A Remote Computer with `status = "offline"` or `"version_mismatch"` fails closed on run
  with `COMPUTER_UNAVAILABLE` and never falls back to Local Computer.
- Host and OS-native adapters write no `session_sandbox_handle` row; only adapters that
  return a physical id persist one.
- The Composer Computer picker trigger is a `combobox`; its menu width follows the trigger,
  so long Computer names clip without an ellipsis.
