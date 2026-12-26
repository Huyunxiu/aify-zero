# 统一插件系统采用原生清单、宿主托管账本与沙箱扩展接缝

> 中文副本。以 `0089-unified-plugin-system-architecture.md` 为准。

Aify Zero 只对外提供一套统一扩展包模型——**插件（Plugin）**，不再拆分为 **Agent 插件** 与
**应用插件**，也不向第三方代码开放内核 **扩展（Extension）**。每个**插件**以根目录原生清单
`aify-plugin.json` 为一等公民，同时通过无损兼容适配器把 `agent-plugins.org`（`plugin.json`）
包归一化到同一内部模型。

## 架构决策

- **内核 `Extension` 严格留在内部；外部能力统一以乐高式 `Plugin` 组合。**
  内核模块（`Memory`、`Artifact`、`Compaction`、`Subagent`、`ToolCatalog`、`McpExtension`、
  `PluginHookExtension`）继续由内核**扩展**装配。_（注：ADR-0091 演进了此条款——交互式创作画布
  迁移为可切换的**内置插件**如 `@aify/artifacts`，常驻静态文件输出保留为内核**交付物**。）_
  第三方不得定义**扩展**，也不得直接替换内核适配器
  （**记忆适配器**、**沙箱适配器**、模型**供应商**或外部 IM 通道）；需要替代方案的**操作者**可关闭
  内置开关并安装第三方**插件**。`aify-plugin.json` 仅在顶层预留 `hostModules` 占位，一期告警跳过。
- **以原生 `aify-plugin.json` 为主干，`agent-plugins.org` 走兼容适配器。**
  两者并存时优先读取 `aify-plugin.json`，省略 `skills`/`mcp`/`hooks` 时可自动复用同目录
  `skills/`、`mcp.json`、`hooks.json`。所有 `./` 包内相对路径的 `realpath` 必须严格位于
  `realpath(pluginRoot)` 之内。
- **统一 `Registry` 抽象与唯一只读 `Install Record` 账本。**
  四类适配器（Aify `@namespace` 静态 JSON 商店、Official MCP Registry `v0.1`、标准 Skill 源含
  `skills.sh` / GitHub 仓库 / Well-Known 索引，以及直连 Git 仓库 / 本地目录）共用 `discover` 与
  `resolve`。整包**插件**与独立**源条目**共用同一宿主托管账本并实现三者物理分离：磁盘上的不可变
  **安装修订版**目录（`~/.aify-zero/plugins/<installId>/<revision>/`）、持久化 `${PLUGIN_DATA}`
  （`~/.aify-zero/plugin-data/<installId>/`）与 SQLite 宿主元数据。远程安装一律锁定不可变版本与完整性
  摘要、离线可用、禁用包管理器生命周期脚本、一期禁用 `headersHelper` 命令鉴权且禁止后台静默升级。
  托管条目不提供 Eject / 复制脱钩；`registryDependencies` 按 `canonicalId` 单版本共享并维护引用计数。
- **沙箱内 `Plugin Hook` 子进程与 `Approval Policy` 单向收紧。**
  通过单个内置 `PluginHookExtension` 将五个生命周期事件（`SessionStart`、`UserPromptSubmit`、
  `PreToolUse`、`PostToolUse`、`Stop`）桥接到会话**沙箱**内的短生命周期子进程。钩子只能收紧而绝不能
  放宽**审批策略**（`allow` 降级为 `continue`，禁用 `updatedInput`，清单禁止自设 `autoApprove`）。
  插件贡献的 **MCP 服务器**默认以 `deferred` **暴露方式**进入**工具目录**，须由**操作者**手动提升为
  `direct`。
- **宿主托管配置、`Managed Secret`、三层 `Capability Scope` 与 `Workspace Trust`。**
  扁平声明式 `config` Schema 由宿主原生渲染并与 MCP `InputSpec` 统一。密钥绝不明文离开服务端：
  以 AES-256-GCM 加作用域/插件 AAD 加密落盘 SQLite（或绑定白名单内的本机环境变量名），仅经显式
  `${secret.<key>}` 占位符按需注入。本机单一安装库在 `operator` / `bot` / `project` 三层作用域激活；
  低层改写 `format: "url"` 端点会熔断高层密钥继承，`McpHost` 按
  `(canonicalServerId, effectiveConfigFingerprint)` 隔离连接池。`primaryDir/.aify-zero/plugins.json`
  仓库声明必须通过带 `dir-sha256` 指纹的**工作区信任**，无人值守运行遇未信任或指纹过期自动降级安全模式。
- **面向二期的受控 UI 扩展接缝与强隔离。**
  外部**主题**严格限定为 `--aify-*` **主题令牌**（加可选内置语法预设名），由宿主校验后重编译挂载到
  `[data-theme="<canonicalThemeId>"]`；`[data-part]` 继续归宿主 `surfaces.css` 独占（收紧 ADR-0067
  对外部分发主题的边界）。交互式**插件视图**以标准 SEP-1865（`2026-01-26`）统一承接 MCP Apps `ui://`
  与包内静态 `./ui/`，运行在跨源隔离、严格 `default-src 'none'` CSP 的**沙箱代理**内（绝不放宽
  ADR-0071 `HtmlPreview` 约束）。开放插槽涵盖对话内工具卡片、`Session Panel` 标签、按需全屏，以及
  全局插件声明的独立主视图页（`ui.pages`，`HIDES_SESSION`——安装启用后默认直接出现在侧边栏独立
  折叠插件区，点击才懒加载沙箱，支持**操作者**固定或隐藏）；设置表单锁死宿主原生渲染，不开放
  第三方 `/settings` iframe、开机强弹页面及向会话列表插队注入。

## 考虑过的方案

- **以 `agent-plugins.org` `plugin.json` 为主干，将 Aify Zero 能力放入 `com.aify-zero/` 子目录。**
  放弃：Aify 原生核心能力（`config`、`registryDependencies`、原生 Hook `matcher`、`themes`、`ui`、
  `templates`）会沦为嵌套偏房，而兼容第三方 `agent-plugins.org` 包本就需要一层适配器。
- **将第三方包硬拆为 `Agent 插件` 与 `应用插件`。**
  放弃：真实集成常把 Skill、MCP Server、Hook、模板与交互视图打包在同一生命周期与配置界面下。
- **为托管 `Skill` 与 `Theme` 提供 Eject / 复制为本地副本出口。**
  放弃：复制脱钩会产生孤立副本与升级漂移；需要本地改写时可新建同名 `host` 技能主动覆盖。
- **允许外部 `Theme` 编写任意 CSS / `[data-part]` 选择器，或开放自定义 `/settings` iframe。**
  放弃：任意选择器可能隐身遮挡**审批卡片**或在 DOM 重构时损坏，设置 iframe 存在**托管密钥**泄露风险。
- **兼容 Claude Code `.claude-plugin/marketplace.json` 合集目录。**
  放弃：Claude 市场条目普遍绑定 Aify Zero 引擎不运行的私有能力（`lspServers`、`outputStyles`、
  `agents` 与旧版 `commands`），强行解析会导致阉割式安装并误导**操作者**。标准扩展包统一经由
  Aify `@namespace` 静态 JSON 商店、`skills.sh`、Well-Known 索引、直连 Git 仓库或本地目录接入。
- **允许 `Plugin Hook` 绕过 `Approval Policy` 或改写工具入参（`updatedInput`）。**
  放弃：钩子绝不能削弱**操作者**审批策略，也不能让实际执行参数与**审批卡片**展示内容脱节。

## 后果

- 演进 ADR-0087：**能力页面**新增统一 `Plugins` 分组，采用四元**能力来源**（`builtin`、`host`、
  `registry`、`plugin`），并为 `local-link` 本地开发目录叠加正交 `Local / Dev` 状态徽标。
- `McpHost`（ADR-0047）将连接池键扩展为 `(canonicalServerId, effectiveConfigFingerprint)`，新授予的
  MCP **放行规则**绑定 `serverIdentity` 并在传输或端点变更时同步失效。
- **插件**升级基于不可变**安装修订版**原子切换，按**装配代际**租约安全懒回收旧目录，提供双槽离线回滚与
  完整性损坏时的 `quarantined` 硬隔离。
- 一期落地统一清单、多源 `Registry`、`Skill` / `MCP Server` / `Plugin Hook` 运行时、宿主托管配置与
  **托管密钥**、三层**能力作用域**、**工作区信任**、冲突诊断与回滚；二期基于已锁定的预留字段与接缝构建
  外部**主题**、**Bot 模板** / **自动化模板**与**插件视图** / **沙箱代理**。
