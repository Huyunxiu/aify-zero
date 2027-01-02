# Glossary Map

> 中文副本。以 [`GLOSSARY-MAP.md`](./GLOSSARY-MAP.md) 为准。

本仓库是多上下文布局。每个术语只在一个上下文里定义，其余上下文引用同一套说法。

## Contexts

- [packages/ui](./packages/ui/GLOSSARY.md)：会话面板与其中的各个视图（文件、改动、终端、产物）。
- [packages/agent](./packages/agent/GLOSSARY.md)：会话里的模型循环，以及进入循环的工具、MCP 服务器和扩展。
- [packages/server](./packages/server/GLOSSARY.md)：Bot、设置、项目、会话行和凭据；Bot、默认 Bot、Bot 主目录、Bot 工作目录、模型与供应商在这里定义；浏览器怎么拿到本机 API 的凭据。
- [packages/db](./packages/db/GLOSSARY.md)：表结构与它的版本历史；数据库语境下的迁移、迁移历史、基线按这里的说法用。
- [packages/sandbox](./packages/sandbox/GLOSSARY.md)：工具在哪跑、按什么读写文件；沙箱与沙箱适配器的区别只在这里定义。
- [apps/desktop](./apps/desktop/GLOSSARY.md)：窗口、托盘与系统通知；图标角色、logo 源、应用图标、托盘图标在这里定义。

## Relationships

- **packages/server → packages/ui**：「侧边会话」与「转正」定义在
  `packages/server/GLOSSARY.md`。面板在「侧边会话视图」里显示一个，不另立说法。
- **packages/ui ↔ packages/server**：服务端计算改动与基线，用的是同一套词；词表只写在
  `packages/ui/GLOSSARY.md`，服务端不另立说法。
  （注意：这里的「基线」指改动对比的基线，和 `packages/db` 里数据库的「基线」不是一回事。）
- **packages/ui ↔ packages/server**：「快捷键」只在 `packages/ui/GLOSSARY.md` 里定义；
  服务端只在用户设置里保存读者改过的绑定，不另起一个词称呼组合键。
- **packages/agent → packages/ui**：会话记录、工具和 MCP 工具的名字出现在会话面板里，面板
  用同一套说法显示它们，不另起词。「审批策略」「审批裁判」「放行规则」按
  `packages/agent/GLOSSARY.md` 的说法用，界面不另立「权限模式」或「auto mode」。
- **packages/ui ↔ packages/agent-client ↔ packages/agent**：审批策略的值域由
  `packages/agent-client` 定义；界面拿它做选项，服务端拿它守入参，agent 包拿它做
  判定。`packages/db` 不依赖协议包，那一列保留同样的字面量并在注释里指明对齐对象。
- **packages/agent ↔ packages/server**：MCP 的「授权令牌」属于第三方服务器；本机 API
  的「访问令牌」属于这台机器，每台设备各持一枚，不要混用这两个说法。
- **packages/server ↔ packages/agent**：运行器启动运行，运行在会话里跑；「回合」「会话记录」
  「运行」「收件箱」「待办项」「发件箱」「投递」「运行器」「暂停」都按
  `packages/agent/GLOSSARY.md` 的说法用。收件箱是入站的那一侧，不要和发件箱混用。
- **apps/desktop ← packages/agent**：桌面只做一件事——把一次「投递」变成一条系统通知。
  它不把发件项叫「通知」；「通知」留给 `packages/agent` 的「完成通知」。桌面只给自己的外
  壳起名：应用图标、托盘图标、logo 源。
- **packages/db ← packages/server**：server 启动时应用迁移，失败就不提供服务；「迁移」
  「迁移历史」只按 `packages/db/GLOSSARY.md` 的说法用，「基线」在数据库语境下也按它、
  在改动对比语境下按 `packages/ui/GLOSSARY.md` 的说法用。
- **packages/server → packages/agent**：「时区」只在 `packages/server/GLOSSARY.md` 里定义；
  日程的规则带一份副本，写进去之后不再跟着设置走。
- **packages/agent → packages/sandbox**：工具只认沙箱，不认具体环境；沙箱缺少某项能力时，
  对应的工具不注册，而不是注册了再报错。
- **packages/sandbox ↔ packages/server**：server 决定一个会话用哪个适配器、什么时候复用；
  「沙箱」「沙箱适配器」只按 `packages/sandbox/GLOSSARY.md` 的说法用，不叫「提供方」——
  那个词在 `packages/server/GLOSSARY.md` 里已经归模型。
- **packages/server → packages/agent, packages/ui**：「自动化任务」「自动化会话」「输出方式」「重复规则」
  「触发窗口」只在 `packages/server/GLOSSARY.md` 定义。`automation-*` 工具、自动化页面和侧栏文件夹都用
  这些词，不再造「日程」或「周期定时器」；定时器仍只表示一次唤醒，定义在 `packages/agent/GLOSSARY.md`。
- **packages/server → packages/agent, packages/ui**：「Bot」「默认 Bot」「Bot 主目录」「Bot 工作目录」
  定义在 `packages/server/GLOSSARY.md`。它们区别于模型循环（`packages/agent/GLOSSARY.md`），
  界面统一使用 `Bot`，不叫「Agent」或「智能体」。
- **packages/server → packages/agent, packages/ui**：「记忆」「记忆作用域」「钉选记忆」「记忆索引」
  「记忆笔记」「记忆适配器」「做梦」「记忆模型」定义在 `packages/server/GLOSSARY.md`。「记忆快照」
  「历史检索」「记忆工具」定义在 `packages/agent/GLOSSARY.md`。记忆扩展与上下文构成里的「记忆」
  类目沿用这些词，服务端把底层存储实现隔离在「记忆适配器」后面。
- **packages/agent → packages/ui, packages/server**：「Artifact（产物）」「Artifact Revision
  （产物版本）」与「Deliverable（交付物）」定义在 `packages/agent/GLOSSARY.md`。「产出文件视图」
  「产出文件卡片条」「产出文件详情标签」「产出文件页」与「预览器注册表」
  （`packages/ui/GLOSSARY.md`）以及服务端的交付物路由都使用「交付物」（`Outputs`）；
  「Artifact」专指由 `@aify/artifacts` 或第三方**插件**提供的交互式创作画布。
- **packages/agent ↔ packages/server → packages/ui**：「Skill」「内置技能」「MCP 服务器」「扩展」
  与「插件钩子」定义在 `packages/agent/GLOSSARY.md`；「MCP 宿主」「插件」「内置插件」「插件清单」
  「注册源」「源条目」「安装记录」「安装修订版」「能力来源」「能力作用域」「托管密钥」「工作区信任」
  「Bot 模板」与「自动化模板」定义在 `packages/server/GLOSSARY.md`；「能力页面」「主题」「插件视图」
  「内嵌视图」与「沙箱代理」定义在 `packages/ui/GLOSSARY.md`。「扩展」仅限内核内部，外部能力一律通过
  「插件」或「注册源」进入，且不与「工具目录」「供应商密钥」「授权令牌」「访问令牌」或「产物版本」混用。
- **packages/agent ↔ packages/agent-client ↔ packages/server → packages/ui**：「运行护栏」与
  「等效 Token」定义在 `packages/agent/GLOSSARY.md`。`packages/agent-client` 持有设置校验、
  三级覆盖解析与 `InterruptReason` 字面量；服务端负责全局、Bot 与自动化的覆盖落库
  （`packages/db` 以注释标明对齐对象）；界面沿用同一套术语展示拦停状态与预算输入框。
- **packages/agent ↔ packages/agent-client ↔ packages/server → packages/ui**：「追踪」「跨度」与
  「视图投影」定义在 `packages/agent/GLOSSARY.md`，「追踪视图」定义在 `packages/ui/GLOSSARY.md`。
  会话事件日志仍是唯一真相；`packages/server` 维护派生的 SQLite 跨度、步骤事实与步骤标签索引，
  并通过同一套查询服务同时支撑界面「追踪视图」与助理只读追踪工具。
- **packages/server ↔ packages/sandbox → packages/agent, packages/ui**：「电脑」「本机电脑」
  「远端电脑」「配对码」与「电脑令牌」定义在 `packages/server/GLOSSARY.md`；「执行代理 (Worker)」
  与「隔离等级」定义在 `packages/sandbox/GLOSSARY.md`。服务端控制面掌管会话、Bot、记忆与审批，
  每台「电脑」运行一个「执行代理」，统一提供会话「沙箱」、工作区文件浏览、Git 改动查询、交互终端
  PTY 以及电脑级/项目级 `stdio` MCP 执行能力。
