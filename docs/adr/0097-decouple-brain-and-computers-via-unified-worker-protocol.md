# Decouple control plane and Computers via a unified Worker protocol

An **Operator** often uses several Mac, Windows, and Linux machines in mixed setups (Electron App,
Server + Web, API-only, or bare machines with nothing installed). Previously, the server assumed
control plane and execution always lived on the same host: UI workspace file routes, Git review
commands, and interactive terminals bypassed `Sandbox` and touched local disk directly, while
ADR-0007 and ADR-0009 assumed host-local bind mounts.

We separate the control plane ("Brain": database, **Sessions**, **Bots**, **Memory**, model loop,
approvals, **Deliverable** archives, and **MCP Host**) from execution **Computers** behind one
transport-agnostic **Worker** protocol:

- **One protocol, three bindings**: **Local Computer** (`id = "local"`) binds to the **Worker**
  core in-process with zero serialization overhead; **Remote Computers** speak the exact same
  protocol over either an outbound reverse WebSocket (using a hashed **Computer Token** minted from
  a 10-minute **Pairing Code**, working across NAT) or an on-demand SSH stdio tunnel (reusing
  `~/.ssh/config` and `ssh-agent` by default and pushing the Brain's exact single-file **Worker**
  bundle).
- **No host-disk backdoors**: AI tools (`read-file`, `write-file`, `glob`, `grep`, shell), UI
  **Files View**, **Changes View** (Git diff), and **Terminal View** (interactive PTY) all route
  through the active **Computer**'s **Worker** / **Sandbox** seam.
- **Brain-hosted pure-Worker distribution and version safety**: For bare machines joining over
  reverse WebSocket, the Brain directly serves a pure-**Worker** install script (`install.sh` /
  `install.ps1`) and its content-hashed single-file **Worker** bundle—zero external CDN required.
  Handshakes negotiate `protocolVersion` and `capabilities`, flag breaking skew explicitly as
  `version_mismatch`, and allow standalone **Worker** watchdogs to self-update when idle.

## Considered Options

- **Federated multi-Brain Remote Control (one full server per computer)**: Requires installing the
  full server on every machine (blocking bare SSH targets), splits **Memory** and **Bot** state
  across computers, and prevents cross-computer **Delegated Bot** orchestration.
- **Direct SSH + SFTP adapter without a unified Worker**: Makes Windows PowerShell escaping and
  remote recursive `glob`/`grep`/file-tree browsing slow and brittle, cannot traverse NAT without
  extra VPN tooling, and duplicates execution logic for machines already running Aify.
- **External public CDN distribution for Worker binaries**: Breaks local development builds, causes
  version-404 races during upgrades, and fails on restricted corporate or regional networks.

## Consequences

- ADR-0007 and ADR-0009 now apply only to local mount-based containers inside a single **Worker**;
  they are no longer global assumptions of the server control plane.
- Future cloud **Computer** providers (such as E2B or Cloudflare Computer) plug behind the same
  execution seam without rewriting **Agent** loops or UI session views.
- Starting a run on an offline or `version_mismatch` **Computer** fails closed (ADR-0008) and
  never falls back silently to **Local Computer**.
