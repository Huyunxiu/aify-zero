# 插件画布底座将常驻交付物与可替换内置插件解耦

> 中文副本。以 `0091-plugin-canvas-foundation-and-deliverable-split.md` 为准。

Aify Zero 将会话产出拆成两项独立职责：常驻内核的**交付物（Deliverable）**（采用操作系统两层
模型分类的静态文件输出），以及运行在统一**插件视图（Plugin View）**与**沙箱代理（Sandbox Proxy）**
平台之上、可一键开关的一等**内置插件（Built-in Plugin）**（例如 `@aify/artifacts`）。本决策
演进 ADR-0089 中“Artifact 永远留在内核**扩展**层”的条款。

## 架构决策

- **分离常驻内核 `Deliverable` 与可替换交互式 `Built-in Plugin`。**
  内核**交付物**始终开启，确保**操作者**不会因为关闭交互插件而漏掉会话生成的文件（CSV 表格、
  PDF、图片、音频、视频、代码或只读静态 HTML 报告）。交互式创作应用（当前为 React/HTML，未来
  可扩展白板、幻灯片、文档、电子表格）作为标准 `aify-plugin.json` **内置插件**分发；关闭
  `@aify/artifacts` 即可将交互画布完整让位给 `open-artifacts` 等第三方**插件**，而不影响基础
  文件感知。
- **基于 SEP-1865（`2026-01-26`）与 `Sandbox Proxy` 的极薄宿主画布底座。**
  第三方**插件**与官方**内置插件**共用同一套 JSON-RPC 2.0 `postMessage` 桥接协议、同一套隔离
  **沙箱代理**（桌面端 `aify-sandbox://<canonical-hash>/` 且显式 `nodeIntegrationInSubFrames: false`；
  Web 端单端口不透明沙箱，配置 `AIFY_SANDBOX_ORIGIN` 时升级双 iframe 代理），以及同一套 `3+1`
  插槽布局（对话内 `ui.toolViews` 的 `Framed + Dock` 卡片与 `input-streaming` 实时进度卡、
  `Session Panel` 的 `ui.panelTabs`、仅限 `operator` 作用域的独立主视图 `ui.pages` 与按需全屏）。
  `aify-plugin.json` 同时预留 `ui.fileViewers`（按扩展名与 MIME 类型匹配），供后续插件接管
  内核**交付物**与 `Files View` 里的富预览/编辑。
- **两档沙箱信任模型（`plugin` 与 `untrusted-content`）。**
  每个**插件视图**声明 `trust: "plugin" | "untrusted-content"`（默认 `"plugin"`）。标记为
  `"untrusted-content"` 的视图（如 AI 现场生成的网页应用）强制断外网（`default-src 'none'`、
  `connect-src 'none'`、禁用第三方域名放行）、无 `allow-same-origin` 不透明源、零凭证注入，并
  在完整**审批策略**、**放行规则**与**插件钩子**管线之上叠加每视图 `tools/call` 白名单。
- **插件无关的 `Inline View` 段落内嵌锚点（`aify-view`）。**
  任意助理回合都可用普通 `aify-view` 围栏代码块（单行 `<id>` 或多行 `id` / `height`）把任意
  **插件视图**嵌入两段解释文字之间。宿主会自动对底部工具卡片去重，并结合视口懒加载限制单会话
  同时活跃的内嵌 iframe 上限。正文流式直出 DSL 围栏（如未来的 `openui` / `json-render`）保持
  为独立的增量渲染轨道。
- **面向 `Built-in Plugin` 的进程内 MCP 传输与通用会话上下文。**
  随应用打包的**内置插件**（`Origin: builtin`）校验与外部**插件**完全一致的 `aify-plugin.json`
  清单，但走进程内 MCP 传输（零额外子进程），允许为核心内置工具声明 `exposure: "direct"`，
  不可卸载，但可在**能力页面**全局关闭或按 **Bot** 关闭。宿主传入通用只读会话上下文
  （`sessionId`、`ancestorSessionIds`、`botId`、`projectId`、`workspaceDir`），让插件无需
  内核专用引用表即可支持 Fork 继承。

## 考虑过的方案

- **将交互式 Artifact 留在内核并另写一套 `postMessage` 桥接。**
  放弃：会与插件体系规划的 SEP-1865 **沙箱代理**重复造轮子，也让第三方 Artifact **插件**永远
  低官方一等。
- **将所有静态文件输出（CSV、PDF、图片）也搬进可关闭的 Artifact 插件。**
  放弃：用户关闭 `@aify/artifacts` 换用 `open-artifacts` 时，会连普通会话文件产出都感知不到。
- **为官方 `Built-in Plugin` 启动 `stdio` 子进程。**
  放弃：额外子进程增加桌面打包复杂度与启动延迟，也会多耗一轮工具发现。
- **在内嵌围栏头里编码运行时名称（如 `aify-view(react)`）。**
  放弃：围栏只是指向已解析视图句柄的通用相框；替换内部渲染引擎不应改动正文排版语法。

## 后果

- ADR-0089 中“Artifact 留在内核**扩展**层”的规则对交互式创作应用被本 ADR 取代；静态文件交付
  保留为常驻内核**交付物**（将在 `@aify/artifacts` Wave 1 里程碑对齐操作系统两层模型）。
- `McpManager` 与 `McpConnection` 接受仅限运行时的进程内 MCP 传输（不进入持久化
  `mcpServerSchema`），并为 SEP-1865 保留工具 `_meta` 与资源读取能力。
- `apps/desktop` 在唯一的 `protocol.registerSchemesAsPrivileged` 调用中同时注册 `aify-sandbox`
  与 `aify-app`，不把 `aify-sandbox://` 加入 `isTrustedDocument`，并补充子框架导航守卫。
- 动态 `ui/update-model-context` 尾部条目挂载在 `priority: 120` 且 `excludeFromPrefixDigest: true`
  的指令段下，避免破坏上游提示词前缀缓存。
