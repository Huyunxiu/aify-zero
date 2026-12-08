# Bot 管理工具保持分层权限边界

运维者在设置页面里管理 Bot。要列出 Bot、查看某个 Bot、为某条工作流新建 Bot，或调整一段
指令，人都必须离开对话、填写表单。默认 Bot 是人在任何配置之前唯一能对话的 Bot，因此它是
向助理提这些要求的自然位置。

Bot 持有秘密：环境变量、带请求头的私有 MCP 服务器，以及沙箱配置。Bot 还决定自己的会话
拿到哪些工具分组。如果每个 Bot 都能修改 Bot，那么一段提示、一个沙箱内的 Bot 或一个子代理
就能抬高自身权限、读到凭据，或把管理权扩散到别的 Bot。

## 决定

- **一个内置工具分组收纳这些工具。** `bots` 分组排在 `subagent` 之后，属于共享的工具分组
  列表。它包含四个直接工具：`list-bots` 与 `get-bot` 读取，`create-bot` 与 `update-bot` 写入。
- **默认 Bot 初始开启该分组。** 内置默认 Bot 以 `toolGroups.bots = true` 播种。每个自定义
  Bot 初始为 `false`，只有运维者能在 Bot 设置里打开该分组。最小化的新建 Bot 对话框保持紧凑，
  因此那里新建的 Bot 也从关闭开始。
- **数据库保持原样。** 只有 TypeScript 的 JSON 列类型增加一个可选的 `bots` 键。SQL 列的
  默认字面量不变，每次插入都写完整的工具分组。早于本次变更的行只有六个键：默认 Bot 读作
  `bots: true`，自定义 Bot 读作 `false`。
- **权限边界是分层的。** `name`、`description`、`instructions`、`defaultModel`、
  `defaultEffort`、`defaultProjectId`、`defaultApprovalPolicy`、`includeGlobalContext`、
  工具分组、技能、全局 MCP 选择、委派策略与压缩覆盖可写。`env`、`sandbox`、私有
  `mcp.servers`、`workspaceDir` 与 `avatarPath` 只读。Bot 设置页面仍是这些字段的唯一写入方。
- **每次读取都脱敏。** Bot 详情用 `envKeys` 代替 `env`；每个私有 MCP 服务器在 stdio 下用
  `envKeys`，在 http 与 sse 下用 `headerKeys`。详情也显示沙箱适配器与镜像，任何工具调用都
  不能写它们。`list-bots` 带 `includeOptions: true` 时返回 Project、已启用的 Model、全局
  技能与全局 MCP 服务器，不返回任何凭据。
- **写入不能抬高权限。** `create-bot` 总是写入 `toolGroups.bots = false`，其入参也不接受该
  分组。`update-bot` 拒绝把该值从 `false` 改为 `true`。HTTP Bot API 保留自己的契约：调用方
  可以用任意工具分组创建 Bot，只有这四个工具会强制关闭该分组。请求的 `defaultApprovalPolicy` 比会话策略更宽松时用一句话
  拒绝，而不是悄悄降低。Bot 永不委派给自己。
- **写入前校验每个引用。** `defaultProjectId`、`defaultModel`、全局技能、全局 MCP 服务器 id
  与委派 Bot id 都对照当前存储校验。无效引用以一句话失败，并点名
  `list-bots({ includeOptions: true })`。委派目标是设置页面提供的同一批活跃 Bot，且永不含
  自身。
- **子代理永不拿到这些工具。** 装配时对子代理强制 `toolGroups.bots = false`，子代理宿主不
  提供端口，且四个工具名在子代理禁用工具集合里。
- **变更在下一次运行生效。** ADR 0032 继续有效：Bot 能力变更只进入之后开始的运行，不进入
  做出该变更的那次运行。
- **客户端无需刷新即可更新。** Bot 服务在创建、更新或删除之后于应用通道广播
  `bots.changed`。页面直接监听通道，并使 Bot 列表、可委派候选与打开的 Bot 设置失效。
- **规则归宿主所有。** `packages/agent` 在 `SessionHostConfig` 上增加 `BotToolsPort`，并新增
  `BotsToolsExtension`。端口背后的服务端适配器是唯一校验引用、脱敏秘密与夹紧策略的接缝。

## 考虑过的选项

- **默认给每个 Bot 开启该分组。** 工具立刻可用，同时也让每段提示、每个委派 Bot 都能修改
  Bot。运维者失去唯一的授权动作。
- **一个删除工具。** 删除 Bot 会一并删除它的会话与文件。对话不是确认这件事的好地方，因此
  工具止于创建、读取与更新。
- **一个单独的 `bot-options` 工具。** 它给每段提示多加一个工具。`list-bots` 上的
  `includeOptions: true` 在模型本来就会发的一次调用里回答同一个问题。
- **为新键重建 SQLite 表。** 该列是 JSON。重建表要付出一次迁移和一段数据丢失风险，而读取方
  能按 `isDefault` 补出缺失的键。
- **让工具替别的 Bot 打开该分组。** 对模型而言只差一句话，却把管理权从一个 Bot 扩散到下一个。
- **让工具写环境变量与私有 MCP 服务器。** 那些值就是秘密。会话记录与上游供应商都会收到它们。
- **为这些工具再加一条 HTTP 路由。** 工具活在 Agent 循环里。再加路由会复制工具 schema 已经
  写明的、面向模型的契约。

## 结果

- 默认 Bot 开箱即可管理 Bot。其它每个 Bot 需要在设置里打开一个开关。
- `readonly` 会话可以查看 Bot，不能创建或修改 Bot，因为审批类别是 `read` 与 `mutate`。
- 工具结果里的 Bot 详情不是 API 的 Bot 详情：它没有秘密值，也没有头像。需要这些字段的读取方
  使用设置页面。
- Bot 服务现在还会写一条通道帧。多客户端场景能看到另一个窗口做出的 Bot 变更，桌面发件箱
  客户端忽略未知的消息类型。
- 由工具、设置页面或另一个客户端做出的 Bot 变更，以同一种方式到达界面。
