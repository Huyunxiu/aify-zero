# Server

> 中文副本。以 `GLOSSARY.md` 为准。

本机 API server：Bot、设置、项目、会话行和凭据，供应商与模型的配置也定义在这一层。
它监听端口、校验凭据、托管 web 产物，把 HTTP 与 WebSocket 两条通道交给浏览器和桌面。

## Language

**Bot**：
独立的持久配置实体，拥有专属身份、模型偏好、指令、能力面、Bot 主目录与 Bot 工作目录；每条会话归属于一个 Bot。
_Avoid_：Agent、智能体、助手、模板

**默认 Bot (Default Bot)**：
系统内置、不可删除的 Bot，承接未指定自定义 Bot 的会话与升级后的历史会话。
_Avoid_：系统 Bot、全局 Bot、兜底 Bot

**Bot 主目录 (Bot Home)**：
单个 Bot 在数据根下的私有目录（`~/.aify-zero/bots/<botId>/`），存放该 Bot 的文件型资源。
_Avoid_：系统目录、配置目录、操作系统目录

**Bot 委派 (Bot Delegation)**：
单个 Bot 的策略，用来指定它的会话可以启动哪些其他自定义 Bot 作为委派 Bot：`none`、`all` 或选定的 Bot id 列表。默认 `none`，永不包含自身；助理从子代理目录读取被允许的 Bot。
_Avoid_：Bot 授权、跨 Bot 权限、子代理白名单

**Bot 管理 (Bot Management)**：
运维者读取和修改 Bot 的权限。内置的 `bots` 工具分组通过四个工具把它交给单个 Bot 的会话：
`list-bots` 与 `get-bot` 读取，`create-bot` 与 `update-bot` 写入。该分组对默认 Bot 初始开启，
对每个自定义 Bot 初始关闭，只有运维者能在 Bot 设置里打开。Bot 管理的变更在下一次运行生效，
子代理永不持有该权限。可写字段是日常配置；环境变量、沙箱、私有 MCP 服务器、工作目录与头像
仍留在设置页面。
_Avoid_：Bot admin、Bot tools、Bot 配置工具

**Bot 工作目录 (Bot Workspace)**：
单个 Bot 跨会话使用的持久工作区，默认位于 Bot 主目录的 `workspace` 子目录；未挂项目时作为默认 `cwd`，挂项目时作为附加可读写根。
_Avoid_：项目目录、会话目录、临时目录

**记忆 (Memory)**：
一个**操作者**、**Bot** 或项目跨会话保留的持久知识：偏好、已验证事实、反复出现的决定和
相互关联的主题记录。它存放在沙箱之外，绝不进入代码仓库工作树。
_Avoid_：Bot 记忆、长期记忆、记忆库、知识库

**记忆作用域 (Memory Scope)**：
**记忆**的三层存储边界之一：`operator`（全 Bot 共享）、`bot`（单个 **Bot** 私有）和
`project`（挂载同一项目的全部 Bot 共享）。
_Avoid_：记忆目录、记忆层级、scope

**钉选记忆 (Pinned Memory)**：
某个**记忆作用域**里的 `PINNED.md` 文件，存放**操作者**明确设定的硬规则。助理可以读取并在
受托时更新它，而**做梦**对它只读，永远不能修改或删除它。
_Avoid_：铁律文件、置顶笔记、pinned rule

**记忆索引 (Memory Index)**：
某个**记忆作用域**里的 `MEMORY.md` 文件。它是该层**记忆笔记**的简短地图，在会话开始时进入
**记忆快照**。
_Avoid_：总索引、记忆摘要

**记忆笔记 (Memory Note)**：
某个**记忆作用域**里除**钉选记忆**和**记忆索引**之外的任意 `.md` 文件。它记录一个主题或
互链参考，助理用 `memory-read` 按需读取。
_Avoid_：记忆条目、记忆片段、笔记文件

**记忆适配器 (Memory Adapter)**：
会话循环与具体**记忆**引擎之间的宿主边界：负责装配会话扩展并接收生命周期事件，而不暴露
存储或整理内部实现。
_Avoid_：记忆提供方、Memory Provider、记忆后端

**做梦 (Dreaming)**：
后台过程：按会话水位读取已结算主会话的新增会话记录与工具动作骨架，核验并纠偏**记忆笔记**，
精简**记忆索引**，同时绝不改动**钉选记忆**。
_Avoid_：记忆整理、Memory Consolidation、记忆清理

**记忆模型 (Memory Model)**：
为**做梦**与**运行进度**旁路扩展配置的可选轻量**模型引用**；未配置时，**做梦**自动回退到
目标 **Bot** 默认模型或全局默认模型，**运行进度**自动降级为零 Token 本地规则提取。
_Avoid_：整理模型、后台模型、observer model

**子代理宿主 (Subagent Host)**：
server 侧的解析器，为一个委派 Bot 运行收集宿主事实：目标 Bot 的目录、模型与推理强度、技能、
MCP 服务器、工具分组和环境变量，以及为子会话单独获取的沙箱。它把这个运行的审批策略与沙箱
适配器压到父会话的安全下限之上。这个词只指这一处解析器，不是运行器的会话宿主。
_Avoid_：子代理运行器、子代理工厂、委派服务

**MCP 宿主 (MCP Host)**：
server 侧拥有全局范围与每个 Bot 的 MCP 服务器的模块：已存的授权令牌、待完成的授权流程，
以及进程级连接。它检查跨范围唯一性，并用同一条规则把一次配置变更变成令牌与连接的变化，
让全局范围与各 Bot 范围不会各自漂移。
_Avoid_：MCP 运行时、MCP 注册表、连接管理器（连接由 agent 包拥有）

**对账 (Reconciliation)**：
把两份配置快照之间的一次变更变成令牌与连接变化的规则：删掉的服务器两者都丢；禁用的服务器
丢连接、留令牌；改动的服务器按资源身份决定令牌去留；没改动的服务器不动。
_Avoid_：同步、清理、失效

**资源 (Asset)**：
由一个 Bot 或一条会话拥有的文件，存放在该所有者目录的 `assets/` 下，经字节路由 `/api/asset`
对外提供。它的去留跟随所有者的删除规则，不会独自比所有者的文件树活得更久。
_Avoid_：静态资源、上传文件、附件、blob

**会话 (Session)**：
列表里的一行：标题、所属 Bot、可选挂载的项目、若干回合、一条分支和最后活动，也是
一次运行发生的地方。
_Avoid_：对话、线程、chat、thread

**自动化任务 (Automation)**：
一个 Bot 拥有的周期任务：提示词、**重复规则**、可选的**触发窗口**、运行配置和启用开关。
它不是会话，也不是定时器；它比创建它的会话活得久。每次触发都在一个自动化会话里运行，
存储层在同一个事务里写运行会话、收件箱行和下一次到期时刻。
_Avoid_：日程、Schedule、周期定时器、cron、定时任务

**重复规则 (Recurrence Rule)**：
决定自动化任务何时触发的规则：固定间隔、每小时的第几分钟、每天某个时间、每周选定的
几天，或每月的某一天。日历规则在写入时固化用户的**时区**。
_Avoid_：日程、cron、调度规则、周期表达式

**触发窗口 (Firing Window)**：
自动化任务可选的时间范围。开始和结束各自可选，正好落在已设边界上的触发也算在窗口内。
窗口里没有下一次触发能落进去时，自动化任务暂停，并留在列表里。
_Avoid_：有效期、活动时间、定时区间

**自动化会话 (Automation Session)**：
一次自动化触发的会话，`kind = "automation"`，带 `automationId`。它有完整转录，也照常读
**记忆**；所有会话列表和记忆读取都写 `kind = "main"`，把它排除在外。
_Avoid_：定时任务会话、后台会话、周期会话

**输出方式 (Output Mode)**：
自动化任务怎么给运行分配会话。`merged` 多次触发复用一个会话，`isolated` 每次新建一个。
切换方式从不删除或迁移运行。
_Avoid_：会话策略、复用模式

**宿主会话 (Host Session)**:
拥有侧边会话的顶层会话。侧边会话读它已落定的回合，并跟随它的 Bot、项目与审批策略；
它不是拥有一次运行的那个服务端模块。
_Avoid_: 主会话、父会话、parent session

**侧边会话 (Side Session)**：
由一条宿主会话拥有的完整会话，用来在它旁边处理一个侧边问题。它有自己的收件箱、运行、
沙箱和会话记录，并通过分叉指针读取宿主的已落定历史。转正之前它不出现在会话列表里，
只出现在宿主的会话面板中。
_Avoid_：侧边对话、旁白会话、btw 会话、side chat

**转正 (Promote)**：
就地让一个侧边会话变成顶层会话：这一行变成 `main` 并离开宿主，不复制任何回合。转正后的
会话在宿主被删除后仍保留它继承来的会话记录。
_Avoid_：提升、升级、独立、graduate

**删除会话 (Delete Session)**：
让一个会话不再出现在任何地方，但保留它的会话记录：列表和读接口都把它当成不存在，将来由回收站
处理。运行中的会话不能删。
_Avoid_：归档、移除、清空、回收站

**会话宿主 (Session Host)**：
位于传输路由与运行器（Runner）加沙箱注册表之间的服务端模块。它统一执行模型引用（Model Ref）与输入种类（Input Kind）准入规则、把运行器错误映射成传输错误、在删除会话时释放整棵子树的沙箱、在停服时清空沙箱，并守卫活跃会话的写入不落到已删行上。
_Avoid_：会话服务、会话管理器、生命周期网关、session service

**宿主装配 (Host Assembly)**：
为一个运行收集宿主事实的 server 模块。一套依赖包与一套核心同时产出主会话的宿主配置与子代理宿主的解析结果。它不是会话宿主，也不是运行器的装配代际。
_Avoid_：会话工厂、host builder、宿主解析器

**供应商 (Provider)**：
对模型服务的一份已配置接入。它持有 API 地址、一种协议、凭据，以及该服务通过它提供的模型。
一个供应商只有一种协议；同一服务要用两种协议就配两条供应商。
_Avoid_：提供商、服务商、渠道

**供应商预设 (Provider Preset)**：
供应商的内置模板：名称、图标、默认协议、它已知协议的默认 API 地址、控制台链接和默认请求头。
预设用来填充新供应商。用户可以选择任意协议，并填写其他值。
_Avoid_：模板、渠道、集成

**供应商密钥 (Provider Key)**：
发起模型调用时带给供应商的凭据。它要么写在供应商行上（`apiKey`），要么只写一个环境变量
的名字（`apiKeyEnv`），而且那个名字必须落在 `AIFY_PROVIDER_KEY_` 命名空间里。两者互斥。
存下来的只是名字，所以读设置永远不会返回密钥本身。界面上这个字段叫「API 密钥」；这里
叫它供应商密钥，因为「API 密钥」也是访问令牌的叫法。
_Avoid_：token、访问令牌、私钥

**模型 (Model)**：
供应商提供的一个可调用模型。模型属于一个供应商，不持有接入配置。
_Avoid_：模型配置、AI 模型

**模型引用 (Model Ref)**：
供应商 id 加模型 id。会话、Bot 和设置用它唯一确定一个模型，不用拼接字符串。
_Avoid_：模型标识、完整模型名

**模型 id (Model Id)**：
供应商上游用来标识模型的字符串，可以自带 `/`。它和界面上的显示名不是一回事。
_Avoid_：上游模型名、wire 名

**API 地址 (API URL)**：
供应商服务的根地址。协议决定 SDK 在它后面追加的路径，例如 `/chat/completions`、
`/responses`、`/messages` 或 `/interactions`。界面只填根地址，不填完整端点。
_Avoid_：基地址、接口根地址、服务地址

**协议 (Protocol)**：
供应商接受的请求格式，例如 `chat-completions` 或 `messages`；它选择 SDK，且不指代供应商或
凭据。一个供应商只有一种协议；同一服务要用两种协议就配两条供应商。
_Avoid_：兼容类型、接口类型

**时区 (Time Zone)**：
用户所在地方的 IANA 名字，存在用户设置里；没配时取宿主。自动化任务的日历规则在写入时
把它固化到自己身上，之后不再跟随设置。
_Avoid_：地区、本地时间、UTC 偏移

**操作者 (Operator)**：
使用这台机器的人。只有一个，没有密码，没有邮箱；每一枚访问令牌都指向他。
_Avoid_：用户、user、账号、管理员

**访问令牌 (Access Token)**：
证明请求来自操作者的凭据。操作者按设备各持一枚——浏览器、手机、桌面壳——每枚
可命名、可单独吊销，不会自己过期。服务端只存它的哈希，所以拿到数据库文件也换
不来一次登录。
_Avoid_：API key、密钥、token、session

**登录票据 (Sign-in Ticket)**：
一张买下一枚访问令牌的凭据。签发十分钟后过期，一次兑换就用掉，所以承载它的地址
被复制走之后很快就一文不值。它不是访问令牌：不指向任何设备，也不出现在设备列表里。
_Avoid_：一次性令牌、one-time token、票据码

**登录链接 (Sign-in Link)**：
让一台设备登录上去的地址。它把一枚登录票据放在查询串里；页面拿票据换到访问令牌，
存下令牌，再把参数抹掉。打开它的设备以那台设备的身份登录，只此一次。
_Avoid_：登录地址、magic link、邀请链接

**就绪消息 (Ready Message)**：
本机 API server 报告自己已经可以服务请求的信号，携带实际监听地址。桌面靠它
知道该把请求转发到哪里；独立启动时没有这条消息，只看终端打印的监听行。
_Avoid_：就绪行、ready line、握手行

**最后活动 (Last Activity)**：
会话的时间所指的那个时刻：它的回合开始或回合结束。改名和标记已读不算活动；
开机恢复、清理残留标记、压缩也不算。它不是「这一行最后一次被写入」的时刻。
_Avoid_：更新时间、最后修改时间、最近使用

**插件 (Plugin)**：
Aify Zero 唯一对外开放的可安装扩展包，由**插件清单**（`aify-plugin.json`，或由
`agent-plugins.org` `plugin.json` 适配）声明，在同一生命周期下组合 Skill、MCP 服务器、
插件钩子及可选的 UI、主题或模板声明。
_Avoid_：Agent Plugin、App Plugin、扩展、Extension

**插件清单 (Plugin Manifest)**：
位于包根目录的声明式元数据文件（`aify-plugin.json`，或由 `agent-plugins.org` `plugin.json`
归一化得到），定义**插件**的身份、组件、配置 Schema 与外部依赖。
_Avoid_：插件配置、plugin config

**注册源 (Registry)**：
外部或本地的能力进货渠道（`@namespace` 静态 JSON 商店、Official MCP Registry、Skill 源、
Git 仓库或本地目录），用于发现并解析可安装能力；与模型侧工具目录严格区分。
_Avoid_：商店索引、Tool Catalog、工具目录、插件库

**源条目 (Registry Item)**：
**注册源**发布的单条可安装清单，按种类分为 `plugin`、`skill`、`mcp-server` 或未来的
`theme`、`template`。
_Avoid_：商店项、能力包、技能条目

**安装记录 (Install Record)**：
宿主托管账本中对应一条已安装**插件**或独立**源条目**的记录，保存规范标识、锁定源版本、
安装模式、归属与依赖引用关系。
_Avoid_：插件记录、Plugin Install Record、安装配置

**安装修订版 (Install Revision)**：
某条**安装记录**落在磁盘上的单个不可变版本快照目录（`<installId>/<revision>/`），用于原子升级、
租约安全回收与离线回滚；与产物版本（Artifact Revision）严格区分。
_Avoid_：插件快照、版本目录、Artifact Revision

**能力来源 (Capability Origin)**：
能力条目在运行时与能力页面中的四元归属标记：`builtin`、`host`、`registry` 或 `plugin`。
_Avoid_：能力归属、来源类型、source kind

**能力作用域 (Capability Scope)**：
**插件**与独立**源条目**的三层激活与配置层级：`operator`、`bot` 与 `project`，与**记忆作用域**
对齐。
_Avoid_：插件作用域、配置层级、plugin scope

**托管密钥 (Managed Secret)**：
由宿主加密托管或由**操作者**绑定到本机环境变量名、按需注入**插件**或独立**源条目**的敏感凭据；
与**供应商密钥**、授权令牌及**访问令牌**严格区分。
_Avoid_：插件密钥、API key、secret config

**工作区信任 (Workspace Trust)**：
**操作者**针对某项目主目录（`primaryDir`）内仓库级能力声明授予的本机信任状态与内容指纹。
_Avoid_：项目信任、仓库白名单、trust file

**Bot 模板 (Bot Template)**：
声明在**插件**或**注册源**中的只读创建蓝图，经**操作者**确认导入后实例化为完全独立的 **Bot**。
_Avoid_：Bot 预设、Bot 配方、智能体模板

**自动化模板 (Automation Template)**：
声明在**插件**或**注册源**中的只读创建蓝图，经**操作者**确认导入并冻结本机**时区**后实例化为
完全独立的**自动化任务**。
_Avoid_：Routine 模板、定时预设、工作流模板

**内置插件 (Built-in Plugin)**：
随 Aify Zero 一并分发、使用标准 `aify-plugin.json` **插件清单**声明的官方第一方**插件**
（`Origin: builtin`）。它通过进程内 MCP 传输运行，不可卸载，但可在能力页面全局关闭或按 **Bot**
关闭，以便让位给第三方**插件**。
_Avoid_：内核扩展、系统插件、system plugin、bundled extension

**电脑 (Computer)**：
一台已登记、可通过**执行代理 (Worker)** 承接会话执行的计算环境（本机或远端 Mac / Windows / Linux
电脑、云 VPS 或未来的云电脑）。它持有自身的操作系统能力清单、默认**隔离等级**、电脑级环境变量及
可选的电脑专属 `stdio` MCP 服务器。
_Avoid_：Node、Machine、节点、机器、Host

**本机电脑 (Local Computer)**：
固定标识为 `local` 的内置**电脑**，与控制面服务端同机并在进程内直连运行。它不可删除，提供单机
零配置的默认体验。
_Avoid_：默认主机、本机节点、Host 节点

**远端电脑 (Remote Computer)**：
位于控制面服务端进程之外的**电脑**，通过主动反向 WebSocket（使用**电脑令牌**）或按需 SSH
stdio 隧道接入控制面。
_Avoid_：远程节点、远端沙箱、云沙箱

**配对码 (Pairing Code)**：
由控制面服务端签发的短时一次性凭据，用于配对一台新的**远端电脑**并换取长期**电脑令牌**；
与用于用户设备登录的**登录票据**严格区分。
_Avoid_：登录票据、邀请码、pairing token

**电脑令牌 (Computer Token)**：
用于一台**远端电脑**在 Worker WebSocket 通道上认证身份的可吊销长期凭据。服务端仅存其哈希；
与**访问令牌**、**供应商密钥**、授权令牌及**托管密钥**严格区分。
_Avoid_：Access Token、API key、设备令牌、worker secret

**大脑身份 (Brain Identity)**：
一台控制面服务端的永久密码学身份，持久化在 `<dataRoot>/brain-identity.json`（`0o600`）。
它包含 Ed25519 签名密钥对、X25519 密钥交换密钥对以及派生出的 `brainId`（`aify_br_<base64url>`）。
所有 **Worker** 在 `/health` 探活时必须校验 `brainId`，并在已知 `brainPublicKey` 时校验针对
新鲜挑战 nonce 的 Ed25519 签名，以拒绝重放响应。
_Avoid_：Server ID、Instance ID、节点标识、主机 ID

**可达端点 (Reachable Endpoint)**：
由 `BrainAccessService` 产出的控制面候选接入地址（`lan`、`tailnet`、`public`、`relay` 或
`loopback`）。其 `reachable` 状态严格等于服务端实际监听范围与候选网络路径的交集；当服务端仅监听
`127.0.0.1` 时，本机局域网与 Tailnet IP 候选地址必须标记为 `reachable: false`（`loopback_only`）。
_Avoid_：Server URL、Host Address、猜测地址、监听地址

**访问模式 (Access Mode)**：
控制面当前的有效网络暴露状态：`loopback_only`（默认隐身，仅监听 `127.0.0.1`、不广播 mDNS）、
`lan`（绑定 `0.0.0.0` 与持久化固定端口并可选广播 `_aify-brain._tcp.local` mDNS），或 `public`
（已配置外部公网地址或已探测到生效的 `tailscale serve` HTTPS 入口）。
_Avoid_：Network Mode、Exposure Level、监听模式、局域网开关

**盲中继 (Blind Relay)**：
配置在 `<dataRoot>/network-access.json`（`relays[]`）中、并以 `relay` 类型**可达端点**暴露的
可选无状态密文转发节点。端到端加密保证令牌、RPC 负载与工作区字节对中继节点全程不可见。
_Avoid_：Tunnel、Proxy Server、明文代理、云隧道
