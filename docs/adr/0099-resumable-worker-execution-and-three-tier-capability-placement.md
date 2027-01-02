# Resumable Worker execution and three-tier capability placement

Long-running agent sessions across consumer Wi-Fi or remote networks fail frequently if every brief
disconnect kills in-flight commands. Meanwhile, running a session on a **Remote Computer** exposes a
physical mismatch when capabilities assume Brain-local disk paths: Brain-installed plugin scripts
cannot run on a remote computer of a different OS, while a Linux Brain cannot reach a Mac's local
Chrome DevTools instance.

We establish two physical rules for remote execution:

- **Resumable command buffering on the Worker**: Every active command or background **Job** runs in
  its own process group on the **Worker** and writes incremental `stdout`/`stderr` bytes to a
  bounded local rolling buffer indexed by byte offset. Brief disconnects never kill the running
  process; on reconnect within the grace window (default 45 seconds), the Brain calls
  `exec.resume(execId, fromByte)` to continue streaming with zero lost bytes. Only disconnects past
  the grace window settle the command as interrupted and pause the **Run** cleanly.
- **Three-tier capability placement by physical locality**:
  1. **Brain tier**: **Memory**, **Built-in Skills**, global and **Bot** **Skills** (served
     directly by the Brain without mounting Brain paths into sandboxes), cloud HTTP and default
     **MCP Servers**, Brain-installed `operator`/`bot` **Plugin Hooks** (JSON-only policy checks
     run on the Brain, never copied cross-OS), and archived **Deliverables** copied back from
     remote computers on presentation.
  2. **Computer tier**: Computer-local `stdio` **MCP Servers** (such as Chrome DevTools on Mac or
     a local database MCP on Linux) attach directly to a **Computer**, launch on that **Computer**'s
     **Worker**, and bridge stdio back into the Brain's **MCP Host**.
  3. **Project tier**: Repository `AGENTS.md`, project `.agents/skills/`, and **Workspace Trust**
     repo **MCP Servers** and project **Plugin Hooks** read and execute directly on the **Project**'s
     **Computer**.

## Considered Options

- **Fail commands immediately on socket drop**: Aborts multi-minute builds and test suites on brief
  Wi-Fi hiccups, making remote execution unreliable for real work.
- **Ship Brain-installed plugins and hooks to Remote Computers**: Fails across operating systems
  (macOS shell scripts or binaries break on Windows) and spreads secrets outside the control plane.
- **Force all `stdio` MCP Servers to run on the Brain**: Prevents sessions on a remote Mac or
  Windows computer from accessing local browsers, local ports, or OS-specific toolchains.

## Consequences

- Brain-owned **Skills** work identically on bare SSH computers with zero pre-installed files.
- **Deliverables** remain viewable and downloadable from the Brain UI after a **Remote Computer**
  sleeps or disconnects.
- **Workers** enforce process-group termination on timeout or stop, and clean up orphaned command
  buffers after a safety TTL if the Brain never returns.
