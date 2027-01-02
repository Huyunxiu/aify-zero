# `@workspace/worker`

Standalone, zero-database, zero-UI execution **Worker** for Aify Zero (ADR-0097).

## Responsibilities

- Speak the transport-agnostic multiplexed RPC and binary-stream protocol (`worker.hello`,
  `worker.ping`, `sandbox.acquire/release`, `fs.*` + `fs.validateDir`, `search.glob/grep`,
  `exec.start/kill`, `pty.open/write/resize/kill`).
- Run identically in-process, over outbound Reverse WebSocket (`/api/worker-ws`), and over future
  SSH stdio tunnels.
- Provide the standalone `aify worker join <brain-url> <pairing-code>` and `aify worker start`
  CLI and compile to a single-file Node 22 ESM bundle (`dist/worker.mjs`) served directly by the
  Brain.
