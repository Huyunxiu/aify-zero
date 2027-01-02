# 永久大脑身份、可达端点与端到端加密盲中继

> 中文副本。以 `0100-brain-identity-reachable-endpoints-and-e2ee-blind-relay.md` 为准。

**大脑（Brain）**服务端会运行在多种网络形态下：仅绑定 `127.0.0.1` 随机端口的 Electron 桌面端、局域网内的独立主机、位于 Tailscale 后的主机，或反向代理后的云端服务器。此前，**远端电脑**配对、**登录链接**生成与安装脚本各自根据 `AIFY_PUBLIC_ORIGIN` 或请求 origin 猜测地址，**Worker** 也只保存一条静态 URL。这带来了三个根因问题：

1. 默认仅监听 `127.0.0.1` 且使用随机端口的桌面端大脑，会生成其他机器连不通且重启即失效的配对命令。
2. **远端电脑**配对与**登录链接**可能给出不一致的外部访问地址。
3. 切换网络或处于 NAT 后时，仅绑定单条硬编码 URL 的 **Worker** 会直接断联，且未校验身份的端口存在被其他服务冒充的风险。

我们在零厂商 SDK 绑定的前提下引入四个协同底座：

- **永久密码学大脑身份（`<dataRoot>/brain-identity.json`，`0o600`）**：首次启动以原子方式创建身份且不覆盖已有文件，生成 Ed25519 签名密钥对与 X25519 密钥交换密钥对，并由 Ed25519 公钥派生永久 `brainId`（`aify_br_<base64url>`）。`GET /health` 返回 `{ ok: true, brainId, protocolVersion }`。请求 `GET /health?challenge=<nonce>` 时，**大脑**还返回该 nonce 以及针对域分离消息的 Ed25519 签名；**Worker** 在配置了 `brainPublicKey` 时必须同时校验 `brainId` 与签名，拒绝无签名或签名错误的响应后才建立连接。这可阻止对公开 `brainId` 的主动重放；缺少公钥的旧配置回退到仅校验 `brainId`，重新配对后可获得签名校验。
- **默认隐身访问模式、固定端口局域网访问与 mDNS（`<dataRoot>/network-access.json`）**：服务端默认处于 `loopback_only` 模式（仅监听 `127.0.0.1`、不广播 mDNS）。当**操作者**开启局域网访问后，服务端锁定并持久化固定端口（默认尝试 `18086`，冲突顺延）、切换监听 `0.0.0.0`，并通过 mDNS 广播 `_aify-brain._tcp.local`（TXT 记录含 `brainId`、`name`、`v=1`）。配置同步预留 `relays[]` 槽位供后续**盲中继**使用。
- **统一权威源 `BrainAccessService` 与不撒谎的可达端点模型**：由单一服务端服务计算所有候选**可达端点**，可达性严格等于“实际监听范围 ∩ 候选网络路径”。仅监听回环地址时，局域网与本机端口 Tailnet 候选端点必须标记 `reachable: false`（`unavailableReason: "loopback_only"`）。网卡发现自动过滤 Docker、VM 与 link-local 虚拟网卡，零 SDK 只读识别 Tailscale CGNAT（`100.64.0.0/10`）及已运行的 `tailscale serve` HTTPS 代理，并保留 `AIFY_PUBLIC_ORIGIN` 最高覆盖权。**远端电脑**配对与**登录链接**均从这一权威源读取推荐地址。
- **多路线 `WorkerConfig v2`、`EndpointRouter` 与预留 E2EE 盲中继槽位**：**Worker** 原子持久化 `{ version: 2, brainId, brainPublicKey, endpoints[], computerId, token, name }`。启动或断线重连时，`EndpointRouter` 按优先级（`lan > tailnet > public > relay`）探活，并校验 `/health.brainId` 与挑战签名，主路线失效时自动切换至次选可用路线，并持久化大脑通过 `worker.hello` 及网络变更推送下发的最新 `endpoints[]`。下一阶段的端到端加密**盲中继**将直接接入预留的 `relays[]` 与 `relay` 端点槽位，中继节点全程仅透传密文，不可见令牌、提示词或工作区字节。

## 备选方案

- **在服务端内置 Cloudflare Tunnel 或 Tailscale SDK**：将核心连通性绑定到单一第三方厂商，强制依赖第三方账号或守护进程，破坏离线局域网与自托管场景。
- **仅监听 `127.0.0.1` 时仍猜测并展示局域网 IP**：会生成在其他设备上必败的命令，误导**操作者**而非诚实呈现实际监听状态。
- **继续在 Worker `config.json` 中只存一条静态 URL**：设备在局域网、Tailnet 与公网/中继路线间切换即失效，只能手动重新配对。
- **多大脑离线双向同步**：会在**会话**、**记忆**与审批间引入脑裂冲突，并不能解决单一控制面远程执行问题。

## 影响

- **远端电脑**配对、一键安装脚本与**登录链接**共享同一权威可达端点模型，不再编造不可达的局域网地址。
- 在配对界面中切换候选端点或手填自定义地址时，`install.sh`、`install.ps1`、CLI 命令与二维码深链实时刷新，不重复消耗**配对码**。
- 端到端加密**盲中继**（`AIFY0-342`）与 Electron 远端大脑模式（`AIFY0-339`）可直接复用 `brainId`、`x25519`/`ed25519` 公钥、`relays[]` 与 `EndpointRouter`，无需修改核心 **Worker** 协议。
