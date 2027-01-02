# 多电脑执行与统一 Worker 架构 — 实施计划

> 中文副本。以 [`multi-computer-execution.md`](./multi-computer-execution.md) 为准。

本文档是已发布在 Linear [AIFY0-332](https://linear.app/aify0/issue/AIFY0-332) 的验收规格（Accepted
Requirement）在仓库中的配套指针。

相关架构决策记录：

- [ADR-0097：通过统一 Worker 协议解耦控制面与电脑](../adr/0097-decouple-brain-and-computers-via-unified-worker-protocol.zh.md)
- [ADR-0098：保持 Bot 与项目彻底正交，并将执行拆分为电脑与隔离等级两轴](../adr/0098-orthogonal-bots-projects-and-two-axis-execution.zh.md)
- [ADR-0099：Worker 可恢复命令执行与三层能力物理归属](../adr/0099-resumable-worker-execution-and-three-tier-capability-placement.zh.md)

## 1. 范围与非目标

### 本期范围（Phase 1）

- 内置**本机电脑**（`id = "local"`，进程内直调 **Worker** 核心）以及任意数量的**远端电脑**
  （覆盖 macOS / Windows / Linux 下的 Electron 桌面端、Server + Web、仅 API、独立纯 **Worker**
  与无预装的 SSH 裸机）。
- 传输无关的统一 **Worker** RPC + 二进制流协议（`worker.hello`、`worker.ping`、
  `sandbox.acquire/release/reconcile`、`fs.*` + `fs.validateDir`、`search.glob/grep`、
  `exec.start/resume/stdin/kill/status`、`pty.open/write/resize/kill`、
  `mcp.spawnStdio/write/close`）。
- 同一协议下的双远端通道：
  1. 主动反向 WebSocket（`/api/worker-ws`），使用由 10 分钟一次性**配对码**换取、仅存哈希的
     **电脑令牌**认证；大脑自带纯 **Worker** 一键安装脚本（`install.sh` / `install.ps1`）与单文件
     脚本分发，支持协议大版本与能力协商、`version_mismatch` 状态及看门狗空闲自升级。
  2. SSH 零安装 stdio 隧道，默认复用 `~/.ssh/config` 与 `ssh-agent`（可选**托管密钥**），自动
     推送带内容哈希的单文件 **Worker** 脚本（要求目标机已有 Node.js，缺失时明确报错提示）。
- Beta 干净领域重构：移除 `Bot.defaultProjectId` 与 `Bot.workspaceDirOverride`；**项目**强绑定一台
  **电脑**；**会话**创建时锁定 `computerId`；执行配置拆为**电脑** × **隔离等级**（`direct < os <
container`）；**Bot** 级路径/命令**放行规则**绑定 `computerId`；沙箱**物理 id** 落库；界面
  **文件视图**、**改动视图**、**终端视图**及大脑侧**技能**读取全部按物理归属解耦。
- Electron 连接模式切换：支持「本地大脑」与「连接远端大脑 + 可选共享本机为远端电脑」。

### 非目标（已为后续阶段留好接缝）

- Docker 容器适配器（后续直接落入 `container` **隔离等级**）。
- E2B、Cloudflare Computer 等云端**电脑**提供方（直接插在**电脑 / Worker** 边界之后）。
- 新建**项目**弹窗内的从 Git 克隆向导。
- Server + Web / 纯 API 一键安装脚本与移动端专用控制界面（大脑与 Worker 解耦后天然支持未来部署
  24 小时大脑供手机端控制）。
- 自建公网 NAT 中转服务器，以及针对已删除 Beta 字段的向后兼容迁移垫片。

## 2. 四个实施里程碑

1. **M1 — 执行接缝与 Beta 领域清理（本机等价闭环）**：
   - 引入新的 `@workspace/worker` 核心包与进程内**本机电脑**绑定。
   - 更新 SQLite 表结构（新增 `computer`、`computer_pairing_code`、`session_sandbox_handle`；更新
     `project`、`bot`、`session`、`automation`）与 `@workspace/agent-client` 共享 Schema。
   - 重构文件视图路由、Git 改动路由、终端 PTY 路由、`glob`/`grep` 工具与大脑侧**技能**读取，彻底
     消除绕过 `Sandbox` / **Worker** 读本机磁盘的后门。
2. **M2 — 远端 Worker 协议、反向 WS 配对与可恢复执行**：
   - 实现多路复用 RPC 帧、`/api/worker-ws`、**配对码**换**电脑令牌**、大脑自带纯 **Worker**
     `install.sh`/`install.ps1` 与看门狗空闲自升级、`aify worker join/start`、按字节偏移续传的
     `exec.resume`、电脑级 `stdio` MCP 透传、设置页「电脑」管理界面，以及 Electron 远端大脑与共享
     本机开关。
3. **M3 — 跨电脑委派与能力收口**：
   - 支持跨电脑**委派 Bot** 运行与跨系统单调**隔离等级**夹紧、远端**工作区信任**/项目钩子/项目
     技能/`AGENTS.md`、远端**交付物**归档回大脑，以及启动时孤儿沙箱巡检清理。
4. **M4 — SSH 零安装通道**：
   - 实现复用 `~/.ssh/config` + `ssh-agent`（及可选**托管密钥**）的 SSH stdio 隧道，自动推送带
     内容哈希的单文件 **Worker** 脚本，覆盖 macOS、Linux 与 Windows OpenSSH 目标机。

## 3. 测试接缝与验收

1. **接缝 1（契约层）**：将 `describeSandboxContract` 跑在进程内**本机电脑**、回环 WebSocket
   **远端电脑**（含断连重连 `exec.resume`、超宽限中断、`version_mismatch` 与空闲自升级）以及 SSH
   stdio 管道上。
2. **接缝 2（Server 集成层）**：通过 HTTP/tRPC + WS + Fake Provider 验证配对与吊销、跨 OS **项目**
   路径校验、**Bot** 解耦与跨系统隔离夹紧、`Allow Rule` 按 `computerId` 隔离、三层 MCP/技能/钩子
   路由、文件/改动/终端路由、离线 Fail-Closed 及 `physicalId` 重启恢复。
3. **接缝 3（多进程真实 E2E）**：Playwright 同时启动大脑 Server 与独立 `aify worker` 操作系统进程
   （指向第二工作区目录），端到端验证配对、远端**项目**、三大面板、电脑专属 `stdio` MCP、命令中途
   重启 Worker 续传、跨电脑**委派 Bot**、离线提示与断线后查看**交付物**。
