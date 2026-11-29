# 连接、凭据与变更对账由一个 MCP 宿主拥有

中文副本。以 `0047-one-mcp-host-owns-connections-and-credentials.md` 为准。

`mcp/` 目录过去有六个浅模块：连接运行时、凭据存储、凭据清理规则、OAuth provider 工厂、
回调处理器、校验规则。四个调用方必须自己维持它们的顺序：用户设置、Bot 服务、Bot 删除、
MCP 路由。

这个顺序漂了。改全局 MCP 服务器时调用 `invalidate()` 把每个连接都标失效，却从不调用
`removeServer()`。被删掉的全局 MCP 服务器于是把连接留到空闲计时或进程结束。同一次调用还
逼着每个没改动的服务器（包括 Bot 私有服务器）在下一个回合重连。改一个 Bot 时却会
`removeServer` 掉被删的服务器，并且只失效改动的那一个。两个调用方，两套规则。

漂移还有第二笔代价。`settings.service.ts` 为了读唯一性校验的范围而 import Bot 仓库；
`session/agent.ts` 从 `bot.service.ts` import 一个值来算 effective 服务器表。

## 决定

`packages/server/src/mcp/host.ts` 里的 `createMcpHost` 是 MCP 子系统的唯一接口。它拥有
凭据存储、待完成的授权流程、provider 工厂，以及进程级的 `McpManager`。它只在会话装配与
审批规则上暴露 manager，因为 agent 包在那个接缝上要的类型就是 `McpManager`。

`assertUnique` 持有跨范围规则：id 在全局服务器与每个 active Bot 的私有服务器之间唯一；
name 只在单个 Bot 的 effective 集合（继承的全局加私有）内唯一。范围快照由调用方给，因为
`createBot` 必须校验一个还没落库的 Bot。

`reconcile(previous, next)` 持有变更规则：

- 从配置里消失的服务器丢掉令牌、待完成的流程与连接；
- 被禁用的服务器丢掉连接、保留令牌，重新启用时不必再让用户授权一次；如果它的 URL、
  transport 或 auth 同时变了，令牌也一起丢掉；
- URL、transport 或 auth 变了的服务器丢掉令牌，并换一条新连接；
- 其它字段变了的服务器保留令牌，并换一条新连接；
- 没改动的服务器保留连接。

调用方先对账，再保存新配置。保存失败时，令牌与连接已经朝安全方向移动：新地址不可能用到
旧令牌，下一次成功保存会把其余部分收敛。

纯解析帮手（`parseBotMcpConfig`、`selectInheritedGlobalMcpServers`、
`resolveBotPrivateServers`、`resolveEffectiveMcpServers`）移到
`packages/server/src/mcp/effective.ts`。它们直接接收 Bot 的环境变量与工作目录，
`session/agent.ts` 于是不再 import `bot.service.ts`。

## 被否掉的做法

- **保留六个模块，加一层薄协调器。** 接口和实现一样大，漂移会在下一个手工排步骤的调用方
  那里回来。
- **让 agent 的 `McpManager` 接管凭据与对账。** ADR-0001 把它定为进程级连接管理器。它
  会需要设置存储与 Bot 范围，agent 包也会依赖 server 配置。
- **把宿主留在 `bot.service.ts`。** 全局设置也要用它，`settings → bot` 的依赖会回来。
- **让宿主自己保存设置与 Bot 行。** 设置与 Bot 模块拥有各自的存储；第二个写入方会搅浑
  归属。
- **先保存再对账。** 清令牌失败后会一直留着，直到有人保存另一份配置，因为下一次保存的
  `previous === next`。

## 后果

- 被删掉的全局 MCP 服务器会关掉连接。没改动的服务器保留连接与代次。`McpManager.invalidate()`
  已删除，任何调用方都不能再把所有连接标失效；失效只剩按服务器这一条路。
- 这个决定取代 ADR-0045 里关于 `McpRuntime` 的那句话。
- `createMcpHost` 接受调用方给的连接工厂。这是生产接口：默认实现打开真实 transport，
  拥有别的 transport 的调用方可以传自己的实现。
- Bot 环境变量变化走 `reconcile` 处理已解析的 stdio 服务器，原来那段 stdio 失效循环消失。
- 回环回调与重定向地址仍归宿主。ADR-0003 不变，ADR-0001 不变。
- 两次并发配置写入可以同时通过 `assertUnique`，因为宿主不拥有设置与 Bot 的写入，无法串行
  它们。重复会在下一次保存时以 `MCP_SERVER_DUPLICATE` 出现，或在运行期表现为工具名互相
  覆盖。单用户的本地服务接受这个限制。
- `McpRuntime`、`validate.ts` 与 `credentials-cleanup.ts` 已删除。`credentials.ts` 留作
  宿主背后的 SQLite 适配器；`oauth-callback.ts` 留作回环路由的模块。
- `packages/server/tests/mcp-host.test.ts` 替换被删叶函数的测试。它用真实 `McpManager`、
  假连接与真实 SQLite 数据库驱动宿主接口。
