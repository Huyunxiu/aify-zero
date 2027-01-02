# Multi-Computer Execution & Unified Worker Architecture — Implementation Plan

This document is the repository companion to the Accepted Requirement published in Linear as
[AIFY0-332](https://linear.app/aify0/issue/AIFY0-332).

Related architecture decisions:

- [ADR-0097: Decouple control plane and Computers via a unified Worker protocol](../adr/0097-decouple-brain-and-computers-via-unified-worker-protocol.md)
- [ADR-0098: Keep Bots and Projects orthogonal and split execution into Computer and Isolation Tier](../adr/0098-orthogonal-bots-projects-and-two-axis-execution.md)
- [ADR-0099: Resumable Worker execution and three-tier capability placement](../adr/0099-resumable-worker-execution-and-three-tier-capability-placement.md)

## 1. Scope & Non-Goals

### In Scope (Phase 1)

- Built-in **Local Computer** (`id = "local"`) running the **Worker** core in-process plus any
  number of **Remote Computers** (macOS, Windows, Linux across Electron, Server + Web, API-only,
  standalone pure **Worker**, and bare SSH machines).
- Unified transport-agnostic **Worker** RPC + binary stream protocol (`worker.hello`,
  `worker.ping`, `sandbox.acquire/release/reconcile`, `fs.*` + `fs.validateDir`, `search.glob/grep`,
  `exec.start/resume/stdin/kill/status`, `pty.open/write/resize/kill`, `mcp.spawnStdio/write/close`).
- Two remote transports over that protocol:
  1. Outbound Reverse WebSocket (`/api/worker-ws`) authenticated by hashed **Computer Token**
     (minted from 10-minute single-use **Pairing Codes**), with Brain-hosted pure-**Worker**
     `install.sh` / `install.ps1` one-liners, protocol major-version negotiation, explicit
     `version_mismatch` status, and watchdog idle self-updates.
  2. Zero-install SSH stdio tunnel reusing `~/.ssh/config` + `ssh-agent` (or an optional
     **Managed Secret** key), pushing the Brain's content-hashed single-file **Worker** bundle
     (requires Node.js on target; fails closed with clear guidance if absent).
- Clean Beta domain refactor: remove `Bot.defaultProjectId` and `Bot.workspaceDirOverride`; bind
  **Project** strictly to one **Computer**; lock `Session.computerId` at creation; split execution
  into **Computer** × **Isolation Tier** (`direct < os < container`); bind **Bot**-scoped path and
  command **Allow Rules** to `computerId`; persist sandbox **Physical Ids** in SQLite; route UI
  **Files View**, **Changes View**, **Terminal View**, and Brain-owned **Skills** cleanly through
  their physical owners.
- Electron mode toggle: "Local Brain" vs "Connect to Remote Brain" + optional "Share this Computer
  as a Remote Computer".

### Out of Scope (Seam-Ready for Next Phases)

- Docker container adapter (drops into `Isolation Tier: container`).
- Cloud **Computer** providers such as E2B or Cloudflare Computer (plug behind the **Computer** /
  **Worker** boundary).
- In-dialog Git clone workflow when creating a **Project**.
- Server + Web / API-only installer scripts and dedicated mobile UI (the decoupled Brain directly
  supports deploying a 24/7 server later for mobile control).
- Self-hosted public NAT relay server and backward-compatible migration shims for dropped Beta
  fields.

## 2. Milestones

1. **M1 — Execution Seam & Beta Domain Cleanup (Local Parity)**:
   - Introduce the new `@workspace/worker` package core and in-process **Local Computer** binding.
   - Update SQLite schema (`computer`, `computer_pairing_code`, `session_sandbox_handle`; update
     `project`, `bot`, `session`, `automation`) and `@workspace/agent-client` schemas (`Computer`,
     `IsolationTier`, `AllowRule.computerId`).
   - Refactor workspace file routes, Git review routes, terminal PTY session routing, `glob`/`grep`
     tools, and Brain-owned **Skill** reads so zero session paths bypass `Sandbox` / **Worker**.
2. **M2 — Remote Worker Protocol, Reverse WS Pairing & Resumable Execution**:
   - Implement multiplexed RPC framing, `/api/worker-ws`, **Pairing Code** → **Computer Token**,
     Brain-hosted pure-**Worker** `install.sh` / `install.ps1` + bundle endpoint + watchdog idle
     self-update, `aify worker join/start`, byte-offset `exec.resume`, Computer-scoped `stdio` MCP
     bridging, **Computers** settings UI, and Electron remote-brain + share-computer mode.
3. **M3 — Cross-Computer Delegation & Capability Hardening**:
   - Support cross-computer **Delegated Bot** runs with monotonic cross-OS `Isolation Tier`
     clamping, remote **Workspace Trust** / project hooks / project skills / `AGENTS.md`, remote
     **Deliverable** archival to the Brain, and startup orphan sandbox reconciliation.
4. **M4 — SSH Zero-Install Transport**:
   - Implement SSH stdio transport reusing `~/.ssh/config` + `ssh-agent` (+ optional **Managed
     Secret** key) with automatic content-hashed single-file **Worker** bundle push across macOS,
     Linux, and Windows OpenSSH targets.

## 3. Testing Seams & Verification

1. **Seam 1 (Contract)**: Extend `describeSandboxContract` across in-process **Local Computer**,
   loopback WebSocket **Remote Computer** (including disconnect/reconnect `exec.resume`, grace
   timeout, `version_mismatch`, and idle self-update), and SSH stdio pipe.
2. **Seam 2 (Server Integration)**: HTTP/tRPC + WS + Fake Provider tests covering pairing and
   revocation, cross-OS **Project** path validation, **Bot** decoupling and cross-OS isolation
   clamping, `Allow Rule` `computerId` isolation, three-tier MCP/Skill/Hook routing, UI
   workspace/review/terminal routes, offline fail-closed behavior, and `physicalId` restart
   recovery.
3. **Seam 3 (Multi-Process E2E)**: Playwright E2E running a Brain server + separate real
   `aify worker` OS process against a second workspace directory, verifying pairing, remote
   **Project**, **Files View**, **Changes View**, **Terminal View**, Computer-local `stdio` MCP,
   mid-command worker restart resumption, cross-computer **Delegated Bot**, offline error UX, and
   **Deliverable** viewing after disconnect.
