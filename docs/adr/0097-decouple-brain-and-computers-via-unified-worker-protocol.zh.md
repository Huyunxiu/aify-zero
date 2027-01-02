# 通过统一 Worker 协议解耦控制面与电脑

> 中文副本。以 [`0097-decouple-brain-and-computers-via-unified-worker-protocol.md`](./0097-decouple-brain-and-computers-via-unified-worker-protocol.md) 为准。

**操作者**常同时拥有多台 Mac、Windows 与 Linux 电脑，且安装形态各不相同（Electron 桌面端、
Server + Web、仅 API 或未安装任何 Aify 软件的裸机）。此前服务端假定控制面与执行环境永远在
同一台机器上：界面的文件视图、Git 改动命令与交互终端都绕过 `Sandbox` 直接访问本机磁盘，而
ADR-0007 与 ADR-0009 也依赖本机目录挂载。

我们将控制面（「大脑」：数据库、**会话**、**Bot**、**记忆**、模型循环、审批、**交付物**存档
与 **MCP 宿主**）与执行**电脑**彻底解耦，统一收束在一条传输无关的 **Worker（执行代理）** 协议
之后：

- **一套协议、三种绑定**：**本机电脑**（`id = "local"`）在进程内零开销直调 **Worker** 核心；
  **远端电脑**通过主动反向 WebSocket（使用由 10 分钟一次性**配对码**换取、仅存哈希的**电脑令牌**，
  天然穿透 NAT）或按需 SSH stdio 隧道（默认复用 `~/.ssh/config` 与 `ssh-agent` 并推送与大脑
  严格同版本的单文件 **Worker** 脚本）使用完全相同的协议。
- **消灭本机磁盘后门**：AI 工具（文件读写、`glob`、`grep`、命令执行）以及界面**文件视图**、
  **改动视图**（Git Diff）和**终端视图**（交互 PTY）全部走目标**电脑**的 **Worker / 沙箱** 接缝。
- **大脑自带纯 Worker 分发与版本安全**：对通过反向 WebSocket 接入的裸机，大脑直接下发纯
  **Worker** 一键安装脚本（`install.sh` / `install.ps1`）与带内容哈希的单文件 **Worker** 脚本，
  不依赖外部 CDN。握手阶段协商 `protocolVersion` 与 `capabilities`，大版本不兼容明确标为
  `version_mismatch`，独立 **Worker** 看门狗外壳在空闲排空后自动平滑自升级。

## 考虑过的方案

- **多大脑联邦远程控制（每台电脑跑一套完整 Server）**：要求每台电脑都装完整服务端（无法接入
  裸机），会导致**记忆**与 **Bot** 状态割裂，也无法由一个总控 Bot 跨机委派并行干活。
- **不建统一 Worker、直接手写 SSH + SFTP 适配器**：在 Windows PowerShell 转义、远端 `glob`/`grep`
  与文件树浏览上脆弱且慢，无法穿透家庭/公司 NAT，且浪费了已装 Aify 电脑的现成进程。
- **依赖外部公网 CDN 分发 Worker 包**：本地开发版无法直接测试，容易在升级窗口期出现 404，且在
  弱网或内网环境频繁失败。

## 后果

- ADR-0007 与 ADR-0009 退缩为单个 **Worker** 内部本地容器挂载的实现约定，不再是控制面的全局前提。
- 未来接入云端**电脑**提供方（如 E2B 或 Cloudflare Computer）只需实现同一执行接缝，无需重写
  **Agent** 循环或界面会话视图。
- 针对离线或 `version_mismatch` 状态的**电脑**发起运行一律明确失败（ADR-0008），绝不静默退回
  **本机电脑**。
