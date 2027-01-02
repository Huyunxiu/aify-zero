# Server

The local API server: bots, settings, projects, session rows, and credentials; this layer also
defines providers and models. It listens on a port, checks credentials, hosts web assets, and
exposes HTTP and WebSocket channels to the browser and the desktop app.

## Language

**Bot**:
One persistent configured entity with its own identity, model preference, instructions, capability
set, Bot Home, and Bot Workspace. Every session belongs to one Bot.
_Avoid_: Agent, 智能体, 助手, 模板

**Default Bot (默认 Bot)**:
The built-in Bot that cannot be deleted. It owns sessions that did not select a custom Bot and
existing sessions after upgrade.
_Avoid_: 系统 Bot, 全局 Bot, 兜底 Bot

**Bot Home (Bot 主目录)**:
The private directory of one Bot under the data root (`~/.aify-zero/bots/<botId>/`). It holds the
file-based resources of that Bot.
_Avoid_: 系统目录, 配置目录, 操作系统目录

**Bot Delegation (Bot 委派)**:
The policy of one Bot that names which other custom Bots its sessions may start as Delegated Bots:
`none`, `all`, or `selected` Bot ids. It defaults to `none`, it never names the Bot itself, and the
Assistant reads the allowed Bots in its Subagent catalog.
_Avoid_: Bot 授权、跨 Bot 权限、子代理白名单

**Bot Management (Bot 管理)**:
The Operator's authority to read and change Bots. The built-in `bots` tool group gives it to the
sessions of one Bot through four tools: `list-bots` and `get-bot` read, `create-bot` and
`update-bot` write. The group starts on for the Default Bot and off for every custom Bot, and only
the Operator turns it on in the Bot settings. A Bot Management change applies on the next Run, and
a Subagent never holds the authority. The writable fields are everyday configuration; the
environment, sandbox, private MCP servers, workspace path, and avatar stay in the settings.
_Avoid_: Bot admin, Bot tools, Bot 配置工具

**Bot Workspace (Bot 工作目录)**:
The persistent cross-session working directory of one Bot, located by default at
`<botHome>/workspace`. It is the default `cwd` when no project is attached, and an extra read/write
root when a project is attached.
_Avoid_: 项目目录, 会话目录, 临时目录

**Memory (记忆)**:
The durable cross-session knowledge of one **Operator**, **Bot**, or **Project**: preferences,
verified facts, recurring decisions, and linked topic records. It lives outside the Sandbox and
never enters a repository working tree.
_Avoid_: Bot 记忆, 长期记忆, 记忆库, 知识库

**Memory Scope (记忆作用域)**:
One of the three storage boundaries for **Memory**: `operator` (shared across all Bots), `bot`
(private to one **Bot**), and `project` (shared across all Bots attached to one Project).
_Avoid_: 记忆目录, 记忆层级, scope

**Pinned Memory (钉选记忆)**:
The `PINNED.md` file inside a **Memory Scope** that holds explicit rules set by the **Operator**.
The Assistant can read it and update it when asked, while **Dreaming** reads it only and never
changes or removes it.
_Avoid_: 铁律文件, 置顶笔记, pinned rule

**Memory Index (记忆索引)**:
The `MEMORY.md` file inside a **Memory Scope**. It is a short map of the **Memory Notes** in that
scope and enters the **Memory Snapshot** at the start of a session.
_Avoid_: 总索引, 记忆摘要

**Memory Note (记忆笔记)**:
Any `.md` file in a **Memory Scope** other than **Pinned Memory** and the **Memory Index**. It
holds one topic or linked reference, and the Assistant reads it on demand with `memory-read`.
_Avoid_: 记忆条目, 记忆片段, 笔记文件

**Memory Adapter (记忆适配器)**:
The host boundary between the session loop and a concrete **Memory** engine: it mounts the
session extension and receives lifecycle events without exposing storage or consolidation internals.
_Avoid_: 记忆提供方, Memory Provider, 记忆后端

**Dreaming (做梦)**:
The background pass that reads settled **Main Session** transcripts and tool-action skeletons after
a session watermark, verifies and corrects **Memory Notes**, trims the **Memory Index**, and never
alters **Pinned Memory**.
_Avoid_: 记忆整理, Memory Consolidation, 记忆清理

**Memory Model (记忆模型)**:
The optional lightweight **Model Ref** configured for **Dreaming** and **Run Progress** sidecar
updates. When unset, **Dreaming** falls back to the target **Bot** default model or the global
default model, and **Run Progress** falls back to zero-token local rule extraction.
_Avoid_: 整理模型, 后台模型, observer model

**Subagent Host (子代理宿主)**:
The server resolver that gathers one Delegated Bot run's host facts: the target Bot's directories,
model and effort, skills, MCP servers, tool groups, and environment, plus the second sandbox
acquired for the child session. It clamps that run's Approval Policy and sandbox adapter to the
parent's floors. The word names this one resolver, not the runner's session host.
_Avoid_: 子代理运行器、子代理工厂、委派服务

**MCP Host (MCP 宿主)**:
The server module that owns the MCP Servers of the global scope and of every Bot: stored
Authorization Tokens, pending Authorization flows, and the process-level connections. It
checks cross-scope uniqueness and applies one rule to turn a configuration change into token
and connection changes, so the global scope and the Bot scopes cannot drift apart.
_Avoid_: MCP runtime, MCP registry, connection manager (the agent package owns connections)

**Reconciliation (对账)**:
The rule that turns one change between two configuration snapshots into stored-token and
connection changes: a removed server loses both; a disabled server loses its connection and
keeps its tokens; a changed server keeps or loses its tokens by resource identity; an
unchanged server is left alone.
_Avoid_: sync, cleanup, invalidation

**Asset (资源)**:
A file owned by one Bot or one session, kept under that owner's directory (`<ownerDir>/assets/`) and
served by the byte route `/api/asset`. Its deletion follows the owner's rule; it never outlives the
owner's file tree on its own.
_Avoid_: 静态资源, 上传文件, 附件, blob

**Session (会话)**:
One row in the list: a title, its owning Bot, an optional attached project, turns, one branch, and
the last activity; it is also where a run executes.
_Avoid_: 对话, 线程, chat, thread

**Automation (自动化)**:
A recurring task that one Bot owns: a prompt, a **Recurrence Rule**, an optional **Firing
Window**, the run settings, and an enabled flag. It is not a Session and it is not a Timer; it
outlives the chat that made it. Each firing runs in an
Automation Session, and the store writes the run session, the inbox item, and the next due time in
one transaction.
_Avoid_: 日程, Schedule, 周期定时器, cron, 定时任务

**Recurrence Rule (重复规则)**:
The rule that gives the firing times of an **Automation**: a fixed interval, a minute of
each hour, a time on each day, selected days of the week, or a day of each month. A
calendar rule freezes the user's **Time Zone** when it is written.
_Avoid_: Schedule, cron, 调度规则, 周期表达式

**Firing Window (触发窗口)**:
The optional time range of an **Automation**. The start and the end are each optional, and a
firing exactly at a set bound is inside the range. When no next firing fits in the window, the
**Automation** pauses and stays in the list.
_Avoid_: 有效期, 活动时间, Schedule window

**Automation Session (自动化会话)**:
The session of one Automation firing, with `kind = "automation"` and an `automationId`. It holds a
full transcript and reads **Memory**, and every session list and every memory read keeps it out by
naming `kind = "main"`.
_Avoid_: 定时任务会话, 后台会话, 周期会话

**Output Mode (输出方式)**:
How an Automation gives its runs a session. `merged` reuses one session across firings; `isolated`
starts a new one each time. Changing it never deletes or migrates a run.
_Avoid_: 会话策略, 复用模式

**Host Session (宿主会话)**:
The top-level session that owns a Side Session. The Side Session reads its settled turns and
follows its Bot, project, and Approval Policy. It is not the server module that owns a run.
_Avoid_: 主会话, 父会话, parent session

**Side Session (侧边会话)**:
A full session that one Host Session owns, started to work on a side question beside it. It
has its own inbox, run, Sandbox, and transcript, and it reads the host's settled history through a
fork pointer. It stays out of the session list and appears only in the host's Session Panel until a
person promotes it.
_Avoid_: side chat, 侧边对话, 旁白会话, btw 会话

**Promote (转正)**:
Turn a Side Session into a top-level session in place: the row becomes `main` and leaves its host,
and no turn is copied. A promoted session keeps its inherited transcript after the host is deleted.
_Avoid_: 提升, 升级, 独立, graduate

**Delete Session (删除会话)**:
Make a session absent from every view while keeping its transcript: list and read endpoints treat it
as absent, and a trash view will handle it later. A running session cannot be deleted.
_Avoid_: 归档, 移除, 清空, 回收站

**Session Host (会话宿主)**:
The server module between the transport routes and the Runner plus Sandbox registry. It enforces
Model Ref and Input Kind rules, maps Runner errors to transport errors, releases subtree Sandboxes
on Delete Session, clears Sandboxes on shutdown, and guards active session writes against deleted rows.
_Avoid_: 会话服务, 会话管理器, 生命周期网关, session service

**Host Assembly (宿主装配)**:
The server module that gathers the host-owned facts of one Run. One dependency bundle and
one core produce the main-session host config and the Subagent Host resolution. It is not
the Session Host and not the runner's Assembly Generation.
_Avoid_: 会话工厂, host builder, 宿主解析器

**Provider (供应商)**:
One configured access to a model service. It holds the API URL, one protocol, the credential, and
the models that the service offers through it. One provider has one protocol only; if the same
service needs two protocols, configure two providers.
_Avoid_: 提供商, 服务商, 渠道

**Provider Preset (供应商预设)**:
A built-in template for a provider: its name, icon, default protocol, default API URLs for the
protocols that it knows, console link, and default headers. A preset fills a new provider. A
person can select any protocol and can enter other values.
_Avoid_: 模板, 渠道, 集成

**Provider Key (供应商密钥)**:
The credential a model call carries to its provider. It is either stored with the provider
(`apiKey`) or named by an environment variable (`apiKeyEnv`), and the name must sit inside the
`AIFY_PROVIDER_KEY_` namespace. The two are mutually exclusive. What is stored is the name, so a
settings read never returns the secret. The settings screen labels this field "API key"; this
document calls it a provider key because "API key" also names the Access Token.
_Avoid_: token, access token, secret key

**Model (模型)**:
One callable model offered by a provider. A model belongs to a provider and holds no access config.
_Avoid_: 模型配置, AI 模型

**Model Ref (模型引用)**:
A provider id plus a model id. Sessions, bots, and settings use it to identify a model uniquely
without joining strings.
_Avoid_: 模型标识, 完整模型名

**Model Id (模型 id)**:
The string an upstream provider uses to identify a model; it can contain `/`. It is not the same
thing as the display name in the UI.
_Avoid_: 上游模型名, wire 名

**API URL (API 地址)**:
The root URL of a provider service. The protocol picks the path that the SDK appends, such as
`/chat/completions`, `/responses`, `/messages`, or `/interactions`. The UI collects only the root
URL, not the full endpoint.
_Avoid_: 基地址, 接口根地址, 服务地址

**Protocol (协议)**:
The request format that a provider accepts, such as `chat-completions` or `messages`; it selects
the SDK and does not name a provider or a credential. One provider has one protocol only; if the
same service needs two protocols, configure two providers.
_Avoid_: 兼容类型, 接口类型

**Time Zone (时区)**:
The IANA name of the user's location, stored in user settings; when unset, it follows the host. A
calendar rule of an Automation freezes this value on itself at write time and does not follow
setting changes after that.
_Avoid_: 地区, 本地时间, UTC 偏移

**Operator (操作者)**:
The person who uses this machine. There is one, with no password and no mailbox; every Access Token
names them.
_Avoid_: 用户, user, account, 管理员

**Access Token (访问令牌)**:
A credential that proves a request comes from the Operator. The Operator carries one per device — a
browser, a phone, the desktop shell — and each is named and revoked on its own. It never expires on
its own. The server keeps only its hash, so a copy of the database file yields no working
credential.
_Avoid_: API key, 密钥, token, session

**Sign-in Ticket (登录票据)**:
A credential that buys one Access Token. It expires ten minutes after it is minted and one exchange
spends it, so a copy of the address that carries it is worth nothing soon after it is read. It is
not an Access Token: it names no device and appears in no device list.
_Avoid_: 一次性令牌, one-time token, ticket code

**Sign-in Link (登录链接)**:
The address that signs one device in. It carries a Sign-in Ticket as a query parameter; the page
exchanges the ticket for an Access Token, stores that, and removes the parameter. Any device that
opens it is signed in as that device, once.
_Avoid_: 登录地址, magic link, 邀请链接

**Ready Message (就绪消息)**:
The signal from the local API server reporting that it can serve requests, carrying the bound
listen address. The desktop app reads it to know where to forward requests; standalone runs do not
emit it and print only a listening line to the terminal.
_Avoid_: 就绪行, ready line, 握手行

**Last Activity (最后活动)**:
The moment a session's time refers to: when a turn starts or ends. Renaming and marking as read do
not count as activity; startup recovery, stale marker cleanup, and compaction do not count either.
It is not "the last time this row was written".
_Avoid_: 更新时间, 最后修改时间, 最近使用

**Plugin (插件)**:
The sole installable external extension package in Aify Zero, declared by a **Plugin Manifest**
(`aify-plugin.json`, or adapted from `agent-plugins.org` `plugin.json`). It bundles Skills, MCP
Servers, Plugin Hooks, and optional UI, Theme, or template declarations under one lifecycle.
_Avoid_: Agent Plugin, App Plugin, 扩展, Extension

**Plugin Manifest (插件清单)**:
The declarative root file (`aify-plugin.json`, or normalized from `agent-plugins.org`
`plugin.json`) that defines a **Plugin**'s identity, components, configuration schema, and
dependencies.
_Avoid_: 插件配置, plugin config

**Registry (注册源)**:
An external or local distribution channel (`@namespace` static JSON store, Official MCP Registry,
Skill source, Git repository, or local directory) that discovers and resolves
installable capabilities; distinct from the model-side Tool Catalog.
_Avoid_: 商店索引, Tool Catalog, 工具目录, 插件库

**Registry Item (源条目)**:
One installable entry published by a **Registry**, classified as a `plugin`, `skill`, `mcp-server`,
or future `theme` or `template`.
_Avoid_: 商店项, 能力包, 技能条目

**Install Record (安装记录)**:
The host-managed ledger row for one installed **Plugin** or standalone **Registry Item**, recording
its canonical id, pinned source, install mode, ownership, and dependency references.
_Avoid_: 插件记录, Plugin Install Record, 安装配置

**Install Revision (安装修订版)**:
One immutable versioned directory snapshot (`<installId>/<revision>/`) on disk belonging to an
**Install Record**, used for atomic upgrades, lease-safe cleanup, and offline rollback; distinct
from an Artifact Revision.
_Avoid_: 插件快照, 版本目录, Artifact Revision

**Capability Origin (能力来源)**:
The four-value attribution of a capability at runtime and on the Capabilities Page: `builtin`,
`host`, `registry`, or `plugin`.
_Avoid_: 能力归属, 来源类型, source kind

**Capability Scope (能力作用域)**:
The three-tier activation and configuration hierarchy for **Plugins** and standalone **Registry
Items**: `operator`, `bot`, and `project`, aligned with **Memory Scope**.
_Avoid_: 插件作用域, 配置层级, plugin scope

**Managed Secret (托管密钥)**:
A sensitive credential encrypted by the host or bound by the **Operator** to a local environment
variable name for on-demand injection into a **Plugin** or standalone **Registry Item**; distinct
from a **Provider Key**, Authorization Token, and **Access Token**.
_Avoid_: 插件密钥, API key, secret config

**Workspace Trust (工作区信任)**:
The local trust state and content fingerprint granted by the **Operator** for repository-declared
capabilities under one Project's `primaryDir`.
_Avoid_: 项目信任, 仓库白名单, trust file

**Bot Template (Bot 模板)**:
A read-only creation blueprint declared in a **Plugin** or **Registry** that instantiates into an
independent **Bot** after **Operator** confirmation.
_Avoid_: Bot 预设, Bot 配方, 智能体模板

**Automation Template (自动化模板)**:
A read-only creation blueprint declared in a **Plugin** or **Registry** that instantiates into an
independent **Automation** with a frozen local **Time Zone** after **Operator** confirmation.
_Avoid_: Routine 模板, 定时预设, 工作流模板

**Built-in Plugin (内置插件)**:
An official first-party **Plugin** bundled with Aify Zero (`Origin: builtin`) and declared by a
standard `aify-plugin.json` **Plugin Manifest**. It runs over an in-process MCP transport, cannot
be uninstalled, and can be disabled globally on the Capabilities Page or per **Bot** so a
third-party **Plugin** can replace it.
_Avoid_: 内核扩展, 系统插件, system plugin, bundled extension

**Computer (电脑)**:
One registered execution machine (physical Mac, Windows, or Linux host, VPS, or future cloud
environment) that runs sessions through a **Worker**. It owns its OS capabilities, default
**Isolation Tier**, machine environment variables, and optional computer-local `stdio` MCP Servers.
_Avoid_: Node, Machine, 节点, 机器, Host

**Local Computer (本机电脑)**:
The built-in **Computer** (`id = "local"`) running in-process on the same machine as the control
plane server. It cannot be deleted and supplies the zero-configuration single-machine default.
_Avoid_: 默认主机, 本机节点, Host 节点

**Remote Computer (远端电脑)**:
A **Computer** outside the control plane server process, connected through an outbound reverse
WebSocket (**Computer Token**) or an on-demand SSH stdio tunnel.
_Avoid_: 远程节点, 远端沙箱, 云沙箱

**Pairing Code (配对码)**:
A short-lived, single-use credential minted by the control plane server to pair a new **Remote
Computer** and exchange it for one permanent **Computer Token**. It is distinct from a **Sign-in
Ticket**, which signs in a user device.
_Avoid_: 登录票据, 邀请码, pairing token

**Computer Token (电脑令牌)**:
A revocable long-lived credential identifying one **Remote Computer** on the worker WebSocket
channel. The server stores only its hash; it is distinct from an **Access Token**, **Provider
Key**, **Authorization Token**, and **Managed Secret**.
_Avoid_: Access Token, API key, 设备令牌, worker secret

**Brain Identity (大脑身份)**:
The permanent cryptographic identity of one control plane server, persisted at
`<dataRoot>/brain-identity.json` (`0o600`). It holds an Ed25519 signing keypair, an X25519
key-exchange keypair, and the derived `brainId` (`aify_br_<base64url>`). Every **Worker** verifies
`brainId` on `/health` and, when it knows `brainPublicKey`, verifies the Ed25519 signature over a
fresh challenge nonce to reject replayed responses.
_Avoid_: Server ID, Instance ID, 节点标识, 主机 ID

**Reachable Endpoint (可达端点)**:
One candidate network address for reaching the control plane (`lan`, `tailnet`, `public`, `relay`,
or `loopback`) produced by `BrainAccessService`. Its `reachable` flag equals the intersection of the
server's active listener scope and the candidate network path; when listening only on `127.0.0.1`,
local LAN and Tailnet IP candidates are marked `reachable: false` (`loopback_only`).
_Avoid_: Server URL, Host Address, 猜测地址, 监听地址

**Access Mode (访问模式)**:
The effective network exposure state of the control plane: `loopback_only` (default stealth on
`127.0.0.1`, no mDNS), `lan` (bound on `0.0.0.0` with a persistent fixed port and optional
`_aify-brain._tcp.local` mDNS broadcast), or `public` (an explicit public origin or active
`tailscale serve` HTTPS origin is available).
_Avoid_: Network Mode, Exposure Level, 监听模式, 局域网开关

**Blind Relay (盲中继)**:
An optional stateless ciphertext-forwarding relay configured in `<dataRoot>/network-access.json`
(`relays[]`) and represented as a `relay` **Reachable Endpoint**. End-to-end encryption keeps tokens,
RPC payloads, and workspace bytes opaque to the relay node.
_Avoid_: Tunnel, Proxy Server, 明文代理, 云隧道
