# `@workspace/worker`

> 中文副本。以 `README.md` 为准。

Aify Zero 的独立、零数据库、零 UI **执行代理（Worker）**（ADR-0097、ADR-0099）。

## 职责

- 使用与传输层无关的多路复用 RPC + 二进制流协议（`worker.hello`、`worker.ping`、`worker.update`、
  `sandbox.acquire/release`、`fs.*` 与 `fs.validateDir`、`search.glob/grep`、
  `exec.start/resume/status/kill`、`pty.open/write/resize/kill`）。
- 将在途命令运行在独立进程组中，并写入按字节偏移索引的有界本地滚动缓冲（带孤儿安全 TTL 清理），
  在断线宽限窗口（默认 45 秒）内重连时通过 `exec.resume(execId, fromByte)` 零丢失续传输出。
- 在握手阶段协商主协议版本 `protocolVersion` 与 `capabilities`，并通过轻量看门狗守护独立的
  `aify worker` 进程：下载并校验 SHA-256、等待在途命令排空、原子切换并平滑重启。
- 支持进程内直连、出站反向 WebSocket（`/api/worker-ws`）以及后续 SSH stdio 通道，编译为由大脑直接
  分发的单文件 Node 22 ESM 产物（`dist/worker.mjs`）。
