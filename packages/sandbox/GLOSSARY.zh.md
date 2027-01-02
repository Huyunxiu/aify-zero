# 沙箱 (Sandbox)

> 中文副本。以 [`GLOSSARY.md`](./GLOSSARY.md) 为准。

会话的工具在哪跑：一个沙箱把文件访问、代码搜索和命令执行收在同一张接口背后，工具只认这个面，
不认具体环境。

## Language

**沙箱 (Sandbox)**：
工具读写文件和运行命令的那个运行环境。它可能跑在本机、容器里，或**远端电脑**上；工具看不出
区别。
_Avoid_：容器、执行器、后端、runtime

**沙箱适配器 (Sandbox Adapter)**：
把某一种具体隔离机制（如本机、Seatbelt、bwrap 或 Apple 容器）映射到**沙箱**契约的代码。
_Avoid_：提供方、供应商、驱动、插件

**本机适配器 (Host Adapter)**：
直接在**执行代理 (Worker)** 所在操作系统上运行命令和文件操作、不提供隔离的**沙箱适配器**。
_Avoid_：本地沙箱、默认沙箱

**原生隔离适配器 (Native Isolation Adapter)**：
在**本机适配器**外层套用平台自带进程约束（macOS Seatbelt 或 Linux bubblewrap）的**沙箱
适配器**，使写入仅落在允许的工作区、会话、临时和构建缓存目录内。
_Avoid_：容器、虚拟机、沙箱套沙箱

**容器 (Container)**：
与宿主文件系统隔离的 Linux 命令执行环境。容器可以实现一个**沙箱**，但**沙箱**不一定需要
容器。
_Avoid_：沙箱、虚拟机

**挂载 (Mount)**：
把宿主目录以相同路径接进**容器**的目录绑定，两侧可见同一份文件改动。
_Avoid_：映射、绑定、volume

**容器适配器 (Container Adapter)**：
让命令运行在**容器**内、并按挂载根目录集合同时校验读与写的**沙箱适配器**。
_Avoid_：Docker、隔离器

**沙箱 id (Sandbox Id)**：
一个会话用于认领其自身**沙箱**的逻辑标识。一个会话对应一个沙箱 id。
_Avoid_：key、缓存键

**物理 id (Physical Id)**：
**沙箱适配器**在环境启动后回报的资源侧标识（例如容器名），由控制面持久化以便重启重连同一
环境并回收孤儿资源。**本机适配器**没有该值。
_Avoid_：handle、句柄、引用

**执行代理 (Worker)**：
运行在某台**电脑**上的轻量执行运行时，对外提供统一的执行协议（文件系统、本地 `glob`/`grep`、
可恢复命令执行、交互终端 PTY、本地隔离适配器以及电脑级/项目级 `stdio` MCP 启动）。**本机电脑**
在进程内运行它，**远端电脑**通过反向 WebSocket 或 SSH stdio 隧道运行它。
_Avoid_：Agent、Daemon、Runner、守护进程

**隔离等级 (Isolation Tier)**：
在 **Bot** 或**电脑**上声明的跨操作系统抽象隔离要求：`direct`（直跑）、`os`（系统级约束，如
Seatbelt 或 bwrap）或 `container`（容器隔离，如 Apple 容器或未来的 Docker）。跨系统安全夹紧
按单调顺序比较（`direct < os < container`），绝不静默降级。
_Avoid_：Adapter、沙箱类型、隔离驱动
