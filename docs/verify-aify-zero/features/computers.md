# Computers

A Computer is the execution environment where a Session or Automation runs. This file
covers the T1 foundation: the built-in Local Computer, Bot/Project/Session/Automation target
resolution, Isolation Tiers, and computer-scoped Bot Allow Rules. Remote Computer pairing
and the Computers settings UI arrive in M2.

## Sub-features

- Built-in Local Computer (`id = "local"`) is provisioned at startup, reports the host OS,
  architecture, shells, and supported Isolation Tiers, and cannot be deleted.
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

Open the Sign-in Link. Create or configure a Bot and open `Tools & Runtime`: `Default
Computer` and `Isolation Tier` are visible; choosing `Container` shows `Container image`;
a reload keeps both values. `General` has no `Default project` field.

Create a Project: when two or more Computers exist, `Computer` sits above `Directory`.
Create a Session in a Project: the Composer shows the Project and its locked Computer.
Open `New Session` with no Project: the Composer lets the reader choose the Computer.

Open `Automations` → `New automation`: with `No project`, a Computer picker sits next to
the Project picker; selecting a Project hides the Computer picker.

## Driving it with the scene

Use any model scene; `edit-then-answer` also proves that a Project-bound Session runs and
edits its file:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
# second terminal, after [verify] ready:
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

T1 has no pairing UI or API for a Remote Computer. An acceptance that needs two Computers
seeds a Remote Computer row into the scene SQLite database at
`.e2e/runs/<stamp>/db/app.db` (`computer` table) after the scene starts. State that premise
in the report; M2 replaces it with pairing.

API read-back uses the machine token in `.e2e/verify/current.json` with `Bearer` auth:

- `POST /api/rpc/computer/list` returns `computers` with Local Computer first.
- `POST /api/rpc/computer/get` and `POST /api/rpc/computer/delete` take `computerId`.
- `POST /api/rpc/computer/delete` with `computerId: "local"` answers
  `CANNOT_DELETE_LOCAL_COMPUTER`.
- `POST /api/rpc/project/list` shows each Project's `computerId`;
  `POST /api/rpc/session/getSession` shows a locked Session's `computerId`;
  `POST /api/rpc/automation/get` shows an Automation's `computerId` (`null` when a Project
  owns it).
- `POST /api/rpc/bot/update` with Bot Allow Rules stores `computerId` in the rule object and
  in the `allow_rule.rule_key` SQLite prefix (`command:<computerId>:` or
  `path:<computerId>:`).

Before a container Isolation Tier check, start the Apple container service as described in
[`docs/development/environment.md`](../../development/environment.md#container-isolation-tier).

Right for a full pass: Local Computer reports the host OS and tiers, delete is refused,
settings persist across reload, duplicate `(computerId, primaryDir)` is refused with
`PROJECT_DIR_EXISTS`, an offline Computer run ends in error without editing files, and an
unsupported tier fails closed without falling back to `direct`.

Automated checks: `packages/server/tests/computer-domain.test.ts`,
`packages/server/tests/session-sandbox.test.ts`, and
`packages/agent/tests/approval/computer-allow-rule.test.ts`. The changed UI surfaces are
covered by `e2e/bots-settings.e2e.ts`, `e2e/journey.e2e.ts`, and `e2e/automation.e2e.ts`;
there is no dedicated Computer E2E case yet.

## Gotchas

- T1 has no Remote Computer pairing UI. Seed Remote Computer rows only to exercise
  multi-Computer selectors, and state the direct write in the acceptance report.
- A Remote Computer row with `status = "offline"` fails closed on run with
  `COMPUTER_UNAVAILABLE`. A row with `status = "online"` and no Worker transport still fails
  closed when it lacks the requested Isolation Tier.
- The Local Computer's supported tiers come from the host probe. `container` needs the
  Apple container service running.
- Host and OS-native adapters write no `session_sandbox_handle` row; only adapters that
  return a physical id persist one.
- The Composer Computer picker trigger is a `combobox`; its menu width follows the trigger,
  so long Computer names clip without an ellipsis.
