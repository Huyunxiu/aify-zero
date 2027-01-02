# 电脑

> 中文副本。以 [`computers.md`](./computers.md) 为准。

电脑是会话或自动化任务运行所在的执行环境。本文件覆盖内置本机电脑、通过反向 WebSocket
（`/api/worker-ws`）接入的独立纯 Worker、大脑自托管的一键安装脚本、`Settings → Computers`
管理页、Bot/项目/会话/自动化 的目标解析、隔离等级，以及按电脑隔离的 Bot Allow Rules。

## 子功能

- 内置本机电脑（`id = "local"`）在启动时自动创建，报告宿主系统、架构、shell 与支持的隔离
  等级，并且不能删除。
- `Settings → Computers`（`/settings/computers`）列出全部已注册电脑，显示实时状态
  （`online`、`offline`、`version_mismatch`）、系统/架构、检测到的 shell、支持的隔离等级、
  最后在线时间、配对向导（10 分钟一次性配对码与可复制的 `install.sh`、`install.ps1` 与
  `aify worker join` 命令）、按电脑配置的环境变量编辑器、默认隔离等级选择、令牌吊销，以及带
  活跃会话保护（`COMPUTER_BUSY`）的删除操作。
- `Settings → Computers` 的 `Network Access` 显示永久 `Brain ID`、访问模式（`Local only`、
  `LAN`、`Public`），以及诚实的回环警告与一键 `Enable LAN Access`。开启局域网访问后锁定持久
  固定端口、监听 `0.0.0.0`，并通过 mDNS 广播 `_aify-brain._tcp.local`。
- `Pair Computer` 弹窗只签发一个配对码；操作者切换候选可达端点或填写自定义 `http://` /
  `https://` 地址时，实时更新 `install.sh`、`install.ps1`、`aify worker join` 与配对二维码
  深链。
- 纯 Worker 分发路由（`/api/worker/pair`、`/api/worker/bundle`、`/api/worker/bundle.sha256`、
  `/api/worker/install.sh`、`/api/worker/install.ps1`）无需操作者访问令牌即可分发单文件
  Node 22 Worker 产物并校验其 SHA-256 摘要。
- Bot 设置没有 `defaultProjectId` 或 `workspaceDirOverride`。`Tools & Runtime` 包含
  `Default Computer` 与 `Isolation Tier`（`Inherit Computer default`、`Direct`、
  `OS Isolation`、`Container`）；选择 `Container` 会显示 `Container image`。
- 每个项目绑定到一台电脑，且 `(computerId, primaryDir)` 唯一。存在多台电脑时，项目弹窗显示
  `Computer`。
- 会话在创建时锁定 `computerId`：已关联项目的电脑 → 无项目草稿的显式选择 → Bot 默认电脑 →
  本机电脑。存在多台电脑时，无项目草稿的输入框显示电脑选择器。
- 自动化任务使用同一套解析公式。只有当项目为 `No project` 且存在多台电脑时，概览页才会在
  项目选择器旁显示电脑选择器。
- Bot 作用域的命令和路径 Allow Rules 携带 `computerId`；在一台电脑上授予的规则不会匹配另一台
  电脑。
- 离线电脑与不支持的隔离等级会以 `COMPUTER_UNAVAILABLE` 或 `ISOLATION_TIER_UNSUPPORTED`
  失败关闭，绝不回退到本机电脑或 `direct`。
- 容器沙箱 Physical Id 持久化在 `session_sandbox_handle`，并在删除会话时释放。

## 如何进入（用户视角）

打开登录链接，进入 `Settings` → `Computers`。确认 `Network Access` 显示永久 `Brain ID`。
当大脑显示 `Local only` 时，点击 `Enable LAN Access`（或在 `Pair Computer` 弹窗内点击同一
按钮）。确认徽标变为 `LAN`、警告消失，且重启后固定端口保持不变。

点击 `Pair Computer` 生成 10 分钟一次性配对码，在目标机器上运行复制的 `aify worker join`
（或 `install.sh` / `install.ps1`）命令。在「大脑接入地址」下拉列表中切换候选可达端点，或
选择「手动填写地址…」；确认三条命令与二维码深链实时更新且不重新消耗配对码。确认远端电脑
上线并显示系统、shell 与隔离等级，可配置默认隔离等级与环境变量，并在空闲时测试吊销令牌或
删除电脑。

新建项目：存在多台电脑时，`Computer` 位于 `Directory` 上方。在远端项目中新建会话：执行工具并
在 `Files`、`Changes`、`Terminal` 视图核对远端工作区。停止 Worker 后确认新发消息以
`COMPUTER_UNAVAILABLE` 失败关闭。

打开 `Automations` → `New automation`：项目为 `No project` 时，项目选择器旁有电脑选择器；
选择项目后电脑选择器隐藏。

## 用现场驱动

使用 `remote-worker-journey` 或 `edit-then-answer`：

```bash
vp run e2e e2e/remote-computer-worker.e2e.ts
```

网络接入与配对端点切换使用 `slow-answer` 现场：

```bash
vp run e2e e2e/network-access-pairing.e2e.ts
```

要验证内置 Web 的独立服务器、签名健康挑战、真实 mDNS 组播、重启持久化与三条安装命令，先构建再
运行实机验证脚本：

```bash
vp run -r build
vp exec tsx docs/verify-aify-zero/scripts/brain-access.ts
```

脚本会启动全新的服务端与 Chromium，将 `report.json`、日志与截图写入
`.e2e/verify/brain-access/<stamp>/`，失败时以非零退出。可用 `--out <dir>` 指定输出目录。
mDNS 检查需要 UDP 组播端口 `5353`。

API 回读使用 `.e2e/verify/current.json` 中的机器令牌和 `Bearer` 鉴权：

- `POST /api/rpc/computer/list` 返回 `computers`，本机电脑排在最前。
- `POST /api/rpc/computer/createPairingCode` 生成 10 分钟一次性配对码并返回
  `installShCommand`、`installPs1Command` 与 `cliCommand`。
- `POST /api/rpc/computer/revokeToken` 清除已存令牌哈希并立即断开实时的 `/api/worker-ws` 连接。
- `POST /api/rpc/computer/get` 与 `POST /api/rpc/computer/delete` 接收 `computerId`。
- `POST /api/rpc/computer/delete` 传 `computerId: "local"` 时返回
  `CANNOT_DELETE_LOCAL_COMPUTER`，存在运行中会话时返回 `COMPUTER_BUSY`。
- `POST /api/rpc/project/list` 显示每个项目的 `computerId`；
  `POST /api/rpc/session/getSession` 显示已锁定会话的 `computerId`；
  `POST /api/rpc/automation/get` 显示自动化任务的 `computerId`（项目持有时为 `null`）。

容器隔离等级检查前，按
[`docs/development/environment.zh.md`](../../development/environment.zh.md#container-隔离等级)
启动 Apple container 服务。

自动化检查：`docs/verify-aify-zero/scripts/brain-access.ts`、
`e2e/remote-computer-worker.e2e.ts`、
`e2e/network-access-pairing.e2e.ts`、
`packages/worker/tests/worker-sandbox-contract.test.ts`、
`packages/server/tests/computer-worker-ws.test.ts`、
`packages/server/tests/computer-domain.test.ts`、
`packages/server/tests/brain-identity-access.test.ts`、
`packages/server/tests/web-dist.test.ts`、
`packages/server/tests/session-sandbox.test.ts` 与
`packages/agent/tests/approval/computer-allow-rule.test.ts`。

## 注意事项

- `vp install`、`vp run verify:changed`、`vp run ready` 与 `vp run e2e` 会在运行测试前构建
  `@workspace/worker`。直接执行 `vp test` 或在开发态读取 `/api/worker/bundle` 前，需先执行
  `vp run @workspace/worker#build`。
- `status = "offline"` 或 `"version_mismatch"` 的远端电脑在运行时以 `COMPUTER_UNAVAILABLE`
  失败关闭，绝不回退到本机电脑。
- 宿主适配器和系统原生适配器不会写入 `session_sandbox_handle` 行；只有返回 physical id 的
  适配器才会持久化。
- 输入框的电脑选择器触发器是 `combobox`；菜单宽度跟随触发器，因此长电脑名会被截断且没有
  省略号。
