# `@workspace/worker`

Standalone, zero-database, zero-UI execution **Worker** for Aify Zero (ADR-0097, ADR-0099).

## Responsibilities

- Speak the transport-agnostic multiplexed RPC and binary-stream protocol (`worker.hello`,
  `worker.ping`, `worker.update`, `sandbox.acquire/release`, `fs.*` + `fs.validateDir`,
  `search.glob/grep`, `exec.start/resume/status/kill`, `pty.open/write/resize/kill`).
- Keep in-flight commands running in isolated process groups with bounded byte-offset rolling
  output buffers and safety TTL cleanup, resuming seamlessly via `exec.resume(execId, fromByte)`
  within the disconnect grace window (default 45 seconds).
- Negotiate major `protocolVersion` and `capabilities` on handshake, and supervise standalone
  `aify worker` processes with a lightweight watchdog that verifies SHA-256 digests, waits for
  in-flight commands to drain, swaps bundles atomically, and restarts cleanly.
- Run identically in-process, over outbound Reverse WebSocket (`/api/worker-ws`), and over future
  SSH stdio tunnels, compiled to a single-file Node 22 ESM bundle (`dist/worker.mjs`) served
  directly by the Brain.
