# `@workspace/worker`

> 中文副本。以 `README.md` 为准。

Aify Zero 的独立、零数据库、零 UI **执行代理（Worker）**（ADR-0097）。

## 职责

- 使用与传输层无关的多路复用 RPC + 二进制流协议（`worker.hello`、`worker.ping`、
  `sandbox.acquire/release`、`fs.*` 与 `fs.validateDir`、`search.glob/grep`、
  `exec.start/kill`、`pty.open/write/resize/kill`）。
- 支持进程内直连、出站反向 WebSocket（`/api/worker-ws`）以及后续 SSH stdio 通道，语义完全一致。
- 提供独立的 `aify worker join <brain-url> <pairing-code>` 与 `aify worker start` 命令，并编译为
  由大脑直接分发的单文件 Node 22 ESM 产物（`dist/worker.mjs`）。
