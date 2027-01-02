# Sandbox

Where session tools execute: a Sandbox provides file access, code search, and command execution
behind one uniform surface so tools do not care which environment runs them.

## Language

**Sandbox (沙箱)**:
The execution environment where session tools read files, write files, and run commands. It can
run on the local machine, inside a container, or on a **Remote Computer**; tools see the same
contract.
_Avoid_: 容器, 执行器, 后端, runtime

**Sandbox Adapter (沙箱适配器)**:
The implementation that maps one concrete environment mechanism (such as host, Seatbelt, bwrap,
or Apple Container) onto the **Sandbox** contract.
_Avoid_: 提供方, 供应商, 驱动, 插件

**Host Adapter (本机适配器)**:
The **Sandbox Adapter** that runs commands and file operations directly on the **Worker**'s OS
without isolation.
_Avoid_: 本地沙箱, 默认沙箱

**Native Isolation Adapter (原生隔离适配器)**:
The **Sandbox Adapter** that wraps the **Host Adapter** with OS-native process restrictions
(macOS Seatbelt or Linux bubblewrap) so writes stay inside allowed workspace, session, temporary,
and build-cache roots.
_Avoid_: 容器, 虚拟机, 沙箱套沙箱

**Container (容器)**:
An isolated Linux environment that executes commands separately from the host filesystem. A
Container can implement a **Sandbox**, but a **Sandbox** does not require a Container.
_Avoid_: 沙箱, 虚拟机

**Mount (挂载)**:
A directory binding that exposes a host path inside a **Container** at the matching path so file
changes are visible on both sides.
_Avoid_: 映射, 绑定, volume

**Container Adapter (容器适配器)**:
A **Sandbox Adapter** that executes commands inside a **Container** and checks both reads and
writes against the mounted root set.
_Avoid_: Docker, 隔离器

**Sandbox Id (沙箱 id)**:
The logical identifier one session uses to claim its **Sandbox**. One session owns one Sandbox Id.
_Avoid_: key, 缓存键

**Physical Id (物理 id)**:
The environment-side resource identifier returned by a **Sandbox Adapter** after startup (such as
a container name), persisted by the control plane so restarts reconnect to the same environment
and clean up orphans. The **Host Adapter** has no Physical Id.
_Avoid_: handle, 句柄, 引用

**Worker (执行代理)**:
The lightweight execution runtime on one **Computer** that serves the unified execution protocol
(filesystem, local `glob`/`grep`, resumable command execution, interactive PTY, local isolation
adapters, and computer-local or project-local `stdio` MCP spawning). **Local Computer** runs it
in-process; a **Remote Computer** runs it over reverse WebSocket or an SSH stdio tunnel.
_Avoid_: Agent, Daemon, Runner, 守护进程

**Isolation Tier (隔离等级)**:
The OS-agnostic isolation requirement selected on a **Bot** or **Computer**: `direct` (no
isolation), `os` (OS-native restriction such as Seatbelt or bwrap), or `container` (container
isolation such as Apple Container or future Docker). Cross-OS clamping compares tiers
monotonically (`direct < os < container`) and never downgrades silently.
_Avoid_: Adapter, 沙箱类型, 隔离驱动
