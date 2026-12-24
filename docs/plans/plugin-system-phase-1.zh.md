# 统一插件系统——一期实现规格说明书（Spec）

> 中文副本。以 `plugin-system-phase-1.md` 为准。

本规格说明书汇总了 [插件系统架构与一期设计地图](https://linear.app/aify0/issue/AIFY0-292/插件系统架构与一期设计地图)（`AIFY0-292`）全部已拍板的架构决策、领域术语、安全边界与经原型验证的交互结论，作为一期直接拆分实现工单与锁定二期扩展接缝的唯一权威交接文档。

相关架构决策记录：

- [ADR-0089：统一插件系统采用原生清单、宿主托管账本与沙箱扩展接缝](../adr/0089-unified-plugin-system-architecture.zh.md)
- [ADR-0087：能力页面将能力类型与来源分离](../adr/0087-capabilities-hub-separates-kind-from-origin.zh.md)
- [ADR-0067：声明式 CSS 主题、`--aify-*` 令牌与 `data-part` 界面部件](../adr/0067-declarative-css-themes-and-ui-parts.zh.md)
- [ADR-0071：交互式产物使用版本化本地运行时资产与内置技能](../adr/0071-interactive-artifacts-use-versioned-local-runtime-assets-and-builtin-skills.zh.md)
- [ADR-0047：单一 MCP 宿主拥有连接与凭据](../adr/0047-one-mcp-host-owns-connections-and-credentials.zh.md)
- [ADR-0031：自动化任务负责周期性工作](../adr/0031-automation-owns-recurring-work.zh.md)

---

## 1. 范围与架构边界

### 1.1 一期交付物

1. 统一**插件（Plugin）**底座（以 `aify-plugin.json` v1 原生**插件清单**为主干 + 无损兼容 `agent-plugins.org` `1.0.0`/`1.1.0` 适配器），以及只读**安装记录（Install Record）** / 不可变**安装修订版（Install Revision）**账本。
2. 多源**注册源（Registry）**抽象（四类适配器）、独立**源条目（Registry Item）**（`skill`、`mcp-server`）、`registryDependencies` 单版本共享安装与 `local-link` 本地开发热重载。
3. 沙箱内**插件钩子（Plugin Hook）**运行时（`PluginHookExtension` 桥接 5 个生命周期事件）、强制默认 `deferred` 的**工具目录（Tool Catalog）**渐进披露，以及单向收紧的**审批策略（Approval Policy）**边界。
4. 宿主原生渲染的扁平 `config` 表单、加密**托管密钥（Managed Secret）**（AES-256-GCM + AAD 与本机环境变量绑定）、三层**能力作用域（Capability Scope）**（`operator` / `bot` / `project`）、按配置指纹隔离的 `McpHost` 连接池，以及**工作区信任（Workspace Trust）**（`primaryDir/.aify-zero/plugins.json`）。
5. 跨来源与跨作用域同名冲突消解、两级全局/会话双视角诊断、租约安全懒回收的原子升级、双槽离线回滚、`quarantined` 完整性硬隔离与熔断机制。
6. 一期**能力页面（Capabilities Page）**（统一 `Plugins` 分组 + `Drawer` 配置/组件/诊断与回滚抽屉，已在 `prototype/aify0-304-plugin-ui` 验证定型）。

### 1.2 本规格锁定的二期接缝（一期仅解析预留字段，不实装运行态）

- 外部**主题（Theme）**（仅限 `--aify-*` 令牌并由宿主重编译、仅归属 `Operator` 全局、零闪烁 `localStorage` 缓存）。
- **Bot 模板（Bot Template）**与**自动化模板（Automation Template）**（包内 Markdown + YAML Frontmatter 与商店同构 JSON、一次性拷贝脱钩与 `templateProvenance` 原地 Diff 吸收）。
- **插件视图（Plugin View）**与**沙箱代理（Sandbox Proxy）**（标准 SEP-1865 `2026-01-26` JSON-RPC 桥接统一承接 MCP Apps `ui://` 与包内静态 `./ui/`、`Framed + Dock` 对话内卡片、`Session Panel` 标签，以及归入侧边栏独立折叠插件区的全局独立主视图页 `ui.pages`）。
- Bot 对话内逛商店（一期保持后端 `Registry.discover()` 对密钥透明，二期在此之上封装经**操作者**确认的对话内安装卡片）。

### 1.3 明确不做（Out of Scope）

- 第三方直接定义内核**扩展（Extension）**、替换**记忆适配器（Memory Adapter）** / **沙箱适配器（Sandbox Adapter）**、新增模型**供应商（Provider）**、接入外部 IM 消息通道或独立 Extension Host 进程（仅在 `aify-plugin.json` 顶层保留 `hostModules` 占位，一期告警跳过）。
- 托管**插件**或独立**源条目**的 Eject / 复制脱钩为本地副本（需要本地改写时可新建同名 `host` **Skill** 主动覆盖）。
- 私有源 `headersHelper` 执行任意 Shell 命令换取动态请求头。
- 插件向会话列表插队注入、开机强制弹窗打开页面、第三方 `/settings` iframe 与外部 `[data-part]` CSS 选择器。

---

## 2. 统一插件清单与安装记录账本

### 2.1 格式识别优先级与兼容适配器

1. 若包根目录存在 `aify-plugin.json`，按 `format: "aify-native"` 加载，忽略同目录为其他客户端保留的 `plugin.json`。当 `aify-plugin.json` 省略 `skills`、`mcp` 或 `hooks` 时，自动复用同目录 `./skills/*/SKILL.md`、`./mcp.json` 与 `./hooks.json`，支持双清单仓库免重复维护。
2. 否则若存在 `plugin.json`，经无损 `agent-plugins.org`（`1.0.0`/`1.1.0`）兼容适配器按 `format: "agent-plugins"` 加载，把 `plugin.json`、`skills/`、`mcp.json` 与 `hooks.json` 归一化为统一的内部 `PluginManifest`。Schema 校验必须按 `$schema` 选择本地内置规则离线执行，严禁加载时联网拉取 Schema。

### 2.2 路径包含与目录约束

- `skills/` 仅自动扫描直接子目录：`./skills/<skill-name>/SKILL.md`（不递归）。
- 所有包内相对路径引用（`./mcp.json`、`./hooks.json`、`./themes/*.css`、`./ui/...`、`./templates/...`、头像文件）必须以 `./` 开头。
- 解析符号链接后，`realpath(target)` 必须严格位于 `realpath(pluginRoot)` 之内，拒绝任何逃逸软链接或目录联接。
- 对齐 `agent-plugins.org` 例外：`stdio` MCP 的 `cwd` 允许指向 `${PLUGIN_DATA}`。

### 2.3 `aify-plugin.json` 顶层结构（`manifestVersion: 1`）

```ts
type AifyPluginManifestV1 = {
  manifestVersion: 1;
  name: string; // 1–64 字符，/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/，禁 "--" 与 ".."
  version: string; // SemVer
  displayName?: string;
  description?: string;
  author?: { name: string; email?: string; url?: string };
  license?: string;
  homepage?: string;
  repository?: string;
  keywords?: string[];
  minHostVersion?: string;

  // 一期实装能力
  skills?: string | string[]; // 默认 "./skills"
  mcp?: string | Record<string, PluginMcpServerSpec>; // "./mcp.json" 或内联
  hooks?: string | PluginHooksSpec; // "./hooks.json" 或内联
  config?: Record<string, ConfigFieldSpec>; // 扁平配置 Schema 子集（见 §5.1）
  registryDependencies?: Record<string, string>; // canonicalId -> SemVer 范围或精确 pin

  // 二期预留接缝（一期解析并做路径校验，二期渲染）
  themes?: ThemeDeclaration[];
  ui?: {
    toolViews?: ToolViewDeclaration[];
    panelTabs?: PanelTabDeclaration[];
    pages?: PageDeclaration[];
  };
  templates?: {
    bots?: (string | BotTemplateSpec)[];
    automations?: (string | AutomationTemplateSpec)[];
  };

  // 未来预留（一期告警跳过）
  hostModules?: unknown;
};
```

### 2.4 前向兼容与故障隔离

- `manifestVersion > 1` 或 `minHostVersion > currentHostVersion`：整包拒绝加载并提示升级 Aify Zero。
- `manifestVersion: 1` 下的未知顶层字段：记录告警并忽略。
- 一期安装拦截：若整包仅声明 `hostModules` 与/或二期字段（`themes`、`ui`、`templates`）而无任何一期可运行能力（`skills`、`mcp`、`hooks` 或一期 `registryDependencies`），直接拦截安装并说明原因；混合包正常安装运行一期能力，并在**能力页面**给出安静提示。
- 单组件故障隔离：同包内单个 **Skill**、**MCP 服务器**或**插件钩子**校验或启动失败时，仅降级该组件，不影响同包其他健康组件。

### 2.5 三者物理分离与 `Install Record`

1. **不可变包体修订版目录（只读）**：`managed-copy` 位于 `~/.aify-zero/plugins/<installId>/<revision>/`；`local-link` 直接指向本地绝对路径。
2. **持久运行数据目录（可写，升级与回滚不丢失）**：`~/.aify-zero/plugin-data/<installId>/`，以 `${PLUGIN_DATA}` 注入运行时。
3. **宿主安装账本（`Install Record`）**：存于宿主 SQLite，不写入包体目录。

```ts
type InstallRecord = {
  installId: string; // 稳定 UUID
  canonicalId: string; // 如 "@official/github-suite"、"@mcp/linear"、"local/my-plugin"
  kind: "plugin" | "skill" | "mcp-server" | "theme"; // "theme" 为二期预留
  format: "aify-native" | "agent-plugins" | "standalone";
  source: ArtifactSource; // 注册源与定位元数据
  pin: ResolvedPin; // { version?, commitSha?, treeSha?, integrity }
  activeRevision: string; // 当前生效不可变目录键
  previousRevision: string | null; // 回滚槽（默认保留最近 1 个健康版本）
  installMode: "managed-copy" | "local-link";
  localPath: string | null; // local-link 时的本地绝对路径
  runtimeName: string | null; // 独立 registry MCP 冲突时的可编辑运行期名称
  enabled: boolean; // 操作者全局总开关
  defaultForAllBots: boolean; // true = 全局默认开启；false = 仅分配给指定 Bot
  disabledComponents: string[]; // 稳定组件键（见 §6.3）
  installedBy: "operator" | "dependency";
  dependents: string[]; // 通过 registryDependencies 引用本条目的 installId 列表
  status: "active" | "quarantined" | "broken";
  installedAt: number;
  updatedAt: number;
};
```

### 2.6 `registryDependencies` 组合套装规则

- 允许纯组合套装（Metapackage：不含自有组件，仅声明 `registryDependencies`）。
- 安装前完整展开依赖 DAG，发现循环依赖立即阻断；汇总整棵树引入的全部能力、MCP 命令/地址、钩子与必填参数，合并为一次安装确认单。
- 同 `canonicalId` 单版本共享：已装版本满足范围时直接复用并追加 `dependents`；出现不兼容版本冲突时一期直接阻断并指明冲突**插件**，由**操作者**显式升级消解。
- 卸载时扣减 `dependents`：对 `installedBy === "dependency"` 且无剩余依赖者的条目，在卸载确认框默认勾选清理；对 `installedBy === "operator"` 的条目绝不自动删除。

---

## 3. 多源 `Registry`、独立散件与 `local-link` 热重载

### 3.1 统一适配器接口与一期 4 类渠道

所有进货源统一实现一套 `RegistryAdapter` 接口：

```ts
interface RegistryAdapter {
  discover(query: DiscoverQuery): Promise<DiscoverPage>;
  resolve(item: RegistryItemRef, pin?: RequestedPin): Promise<ResolvedArtifact>;
}
```

一期内置 4 类渠道：

1. **Aify `@namespace` 静态 JSON 商店（一等公民）**：托管静态 `registry.json`（小源可内联条目，大源配合 `https://acme.com/r/{name}.json` 模板），以 `@namespace/name` 天然消解跨源同名冲突。
2. **Official MCP Registry（`v0.1`）**：对接 `GET /v0.1/servers`、`/versions`、`/versions/{version}`（`server.json` `2025-12-11`），从 `_meta["io.modelcontextprotocol.registry/official"]` 读取生命周期状态。
3. **标准 Skill 源**：通过 `skills` 库接入 `skills.sh` 与 GitHub `owner/repo`（预解析 40 位 `commitSha` 锁版、关闭遥测、拒绝符号链接），并通过统一安全 HTTP 客户端支持 `/.well-known/agent-skills/index.json`（及 `discovery/0.2.0` 的 `/.well-known/skills/index.json`）。
4. **直连 Git 与本地目录源**：直接填写 Git 仓库 URL（锁定 40 位 `commitSha` 并禁用 Git hooks 与递归子模块）或本地目录（`managed-copy` 只读快照）。

`RegistryItemKind` 一期支持 `plugin`、`skill`、`mcp-server`，协议层预留 `theme` 与 `template`。内置只读预设源 `@skills`（默认启用）、`@mcp`（默认关闭）与未来的 `@official`（默认关闭）可启停不可删除；**操作者**可自由增删自定义 `@namespace` 静态源、Skill 源及直连 Git/本地源。

### 3.2 私有源鉴权、锁版、离线缓存与显式升级

- **私有源鉴权**：HTTP 源仅支持在请求头引用宿主环境变量或宿主密钥（`Authorization: Bearer ${TOKEN}`），私有 Git 源复用本机 Git 凭据；严禁将明文凭据写入配置或 URL；**一期禁用 `headersHelper` 命令鉴权**。
- **安装即锁版**：所有远程安装一律锁定不可变标识（精确 SemVer 或 40 位 Git `commitSha` + `integrity` 摘要 `sha256`/`sha512`/`dir-sha256`），拒绝浮动 `@latest`；外部包管理器一律禁用生命周期脚本（`runScripts: false`）。
- **离线可用**：已装修订版常驻本地只读目录，注册源索引做短期本地缓存——断网可浏览上次缓存目录，已装能力 100% 离线运行。
- **显式手动升级**：宿主可提示可用更新，但**严禁后台静默自动升级**。

### 3.3 散装 `MCP Server` 多分发形态

当 Official MCP Registry 条目同时提供多种分发形态时：

- 默认优先推荐免装本地运行时的 `remote`（`streamable-http`）。
- 允许**操作者**切换一期支持的本地包形态（`npm`、`pypi`、`mcpb`）；不支持或缺少运行时的形态（`nuget`、`cargo`、缺 `uv`/`node`）灰显并标明原因。
- 将选定分发形态与精确版本号钉死在 `Install Record` 上。
- 非 OAuth 的 `KeyValueInput` / `InputSpec` 归一化为统一 `config` Schema（§5.1）；OAuth 继续完全由 `McpHost` 管理（ADR-0047）。

### 3.4 `local-link` 开发态与热重载

- 在 `Install Record.localPath` 直接保存本地绝对目录路径（不创建操作系统软链接，规避跨平台权限问题），仍强制执行 `realpath` 边界校验。
- 同时支持整包目录（含 `aify-plugin.json` / `plugin.json`）与单技能目录（仅含 `SKILL.md`，自动识别为 `local-link` 独立 `skill`）。
- 监听 `aify-plugin.json`、`mcp.json`、`hooks.json`、`SKILL.md` 变更（防抖 + 手动「立即重载」按钮）：
  - **Skill** 与**插件钩子**变更在下一次**运行（Run）**（新**装配代际**）生效，绝不中途篡改正在运行的回合；
  - **MCP 服务器**变更触发 `McpHost.reconcile`，下一轮自动重建连接；
  - 目录缺失或清单语法错时，保留 `Install Record`、配置、密钥与 `${PLUGIN_DATA}`，置为 `status: "broken"` 并原地标红报错，修复后自动恢复。
- `local-link` 豁免 `integrity` 校验，并在 `registry` 与 `plugin` 条目上统一叠加正交的 `Local / Dev` 徽标。

---

## 4. `Plugin Hook`、`Tool Catalog` 与 `Approval Policy` 边界

### 4.1 内核 `Extension` 与外部 `Plugin` 的分工

- `Extension`（`packages/agent`）严格限定于内核内部装配（`Compaction`、`Subagent`、`Title`、`ToolCatalog`、`McpExtension`、`PluginHookExtension`、内置 `Memory`、内置 `Artifact`）。
- 外部能力统一以乐高式**插件**组合；内置可开关能力（如 `Memory`、`Artifact`）允许**操作者**关闭后改用第三方**插件**替代。

### 4.2 五个生命周期事件与原生 `matcher`

单个内置 `PluginHookExtension` 桥接 5 个对齐 `agent-plugins.org` `1.1.0` 的事件：

| 事件               | 触发边界                                                                  | 阻断 / 决策能力                      |
| ------------------ | ------------------------------------------------------------------------- | ------------------------------------ |
| `SessionStart`     | 会话首次装配（及 `Compaction` 后按需）；服务端重启重放绝不重复触发        | 仅补充上下文                         |
| `UserPromptSubmit` | 仅真正的**操作者**用户输入（排除 `Timer` 与 `Completion Notice`）         | `deny` / `continue` + 上下文         |
| `PreToolUse`       | 工具调用前（`pre_tool_call`）                                             | `deny` / `ask` / `continue` + 上下文 |
| `PostToolUse`      | 工具调用后（`post_tool_call`）                                            | 仅补充上下文                         |
| `Stop`             | 助理主回答落定为 `done` 后（排除 `wait_review`）；挂异步 `Extension Task` | 仅异步观察（不可阻断结束或强迫续跑） |

- 原生 `aify-plugin.json` 钩子支持可选声明式 `matcher`（按 `tool_profile` 或精确工具名），由宿主先匹配再拉起子进程；`agent-plugins.org` `hooks.json` 无 `matcher` 按规范透传。

### 4.3 单向收紧原则与 `Tool Catalog` 渐进披露

- **插件钩子只能收紧审批策略**：
  - `decision: "allow"` 一律降级为 `continue`（绝不绕过 `readonly`、`edit` 或**审批裁判**）。
  - `decision: "deny"` 永远硬否决（携带 `reason` 返给模型），即使在 `unrestricted` 策略下也生效。
  - 原生 `decision: "ask"` 可把命中 `Fast Path` 或 `auto` 放行的调用升级为人工审批（仅 `unrestricted` 仍放行；需微调 `resolveCallDecision`）。
  - 一期禁止 `updatedInput`，确保**审批卡片**展示参数与实际执行参数一致。
- **插件 MCP 服务器**：
  - 清单或 `mcp.json` 中的 `autoApprove` 一律强制忽略（默认 `false`），仅**操作者**可在宿主侧授予 `autoApprove` 或**放行规则**。
  - 沿用 `McpApprovalAdapter` 分类（`destructiveHint: true` -> `mutate`，`readOnlyHint: true` -> `read`，未标注 -> `unknown`）。
  - **工具目录渐进披露**：全部插件 MCP 服务器强制默认 `exposure: "deferred"`；清单内 `exposure: "direct"` 仅作为界面推荐提示，须由**操作者**在**能力页面**手动切换后生效。

### 4.4 沙箱执行、`readonly` 透传与衍生会话

- 所有**插件钩子**在当前会话**沙箱**内通过 `Sandbox.exec`（补齐 `stdin` 管道）运行；活跃插件修订版目录挂入 `readOnlyDirs`，`${PLUGIN_DATA}` 挂为可写。
- `readonly` 策略下，已通过信任的**插件钩子**照常运行（保障只读态安全护栏与第三方记忆 `SessionStart` 可用），并通过 `stdin` JSON 透传 `approval_policy`。安全由三道闸门兜底：**工作区信任** + 会话**沙箱** + 宿主全局紧急开关（**一键禁用全部 Plugin Hook**）。
- **按插件严格隔离环境变量**：仅注入沙箱基础环境、`PLUGIN_ROOT`、`PLUGIN_DATA` 及本插件声明并解析后的 `${config.*}` / `${secret.*}`；严禁注入 `AIFY_PROVIDER_KEY_*`、本地**访问令牌**及其他插件/MCP 的密钥。
- **衍生会话边界**：
  - 内置**子代理**（`general`、`explore`、`plan`）继承父会话的 `PreToolUse` / `PostToolUse` 钩子（对齐继承审批策略），不触发 `SessionStart` / `UserPromptSubmit` / `Stop`。
  - **委派 Bot**、**侧边会话**与**自动化会话**按自身装配的插件集正常触发。

### 4.5 载荷契约、`additional_context` 与故障处理

- **`stdin` JSON**：包含 `session_id`、`session_kind`、`approval_policy`、`project_dir` 与标准 `tool_profile`（`file.read` = `read-file`/`glob`/`grep`；`file.modify` = `write-file`/`edit-file`/`delete-file`；`shell` = `bash`/`powershell`；`mcp` = `server__tool`；`web.fetch` = `web-fetch`；`web.search`；其余归 `other`）。`Stop` 附带本轮用户输入与助理最终回复纯文本（不含敏感工具原始输出）。大字段（`tool_input`、`tool_output`、`Stop` 文本）按 **64 KB** 截断并标 `truncated: true`。
- **缓存友好型 `additional_context`**：绝不改写**系统提示**，也不篡改界面用户气泡原文：
  - `SessionStart`：首次运行冻结生成并写入**会话事件日志**，重启重放原字节还原（单条上限 **8 KB**）。
  - `UserPromptSubmit`：作为模型侧隐藏上下文块紧跟本轮用户消息（单条上限 **4 KB**）。
  - `PreToolUse` / `PostToolUse`：附在当次 `tool-result` 文本末尾并标明插件来源（单条上限 **4 KB**）。
  - 单次事件全部钩子合计上限 **16 KB**（超长截断并附标记）。
- **超时、取消、退出码与并发**：
  - 默认超时 **30 秒**，上限 **120 秒**；`stdout`/`stderr` 采集上限 **64 KB**；会话 `abortSignal` 透传立即终止子进程树。
  - 任意非零退出码（含 `exit 2`）、超时或非法 JSON 一律视为**执行失败**，绝不当作 `deny`。
  - 同事件命中多条钩子时并发执行；决策按最严折叠（`deny` > `ask` > `continue`），`additional_context` 按确定性顺序拼接（见 §6.3）。
  - 默认 fail-open：跳过并给**操作者**非阻塞告警；同一**装配代际**内连续失败或超时 **3 次**自动静音至本代际结束。
  - 原生 `PreToolUse` `onError: "deny"`（fail-closed）：绝不自动熔断放行，保持拦截并提供 §6.6 逃生舱。

---

## 5. 宿主托管配置、`Managed Secret`、`Capability Scope` 与 `Workspace Trust`

### 5.1 扁平 `config` Schema 子集

`aify-plugin.json` 的 `config` 与归一化后的 MCP `InputSpec` 共用同一扁平 Schema 子集：

- 类型：`string`、`number`、`boolean`、`enum`、`string[]`。
- 修饰符：`secret?: boolean`、`title?`、`description?`、`default?`、`required?: boolean`、`format?: "url" | "path" | "directory"`。
- 一期不支持嵌套对象、对象数组、`oneOf` 与 `if/then` 条件表单。
- `format: "path" | "directory"` 仅作界面控件提示与校验，**绝不自动穿透沙箱挂载宿主机目录**；`format: "url"` 联动端点改写密钥熔断规则（§5.5）。

### 5.2 按需占位符注入与防泄露护栏

- 仅通过显式 `${config.<key>}`、`${secret.<key>}` 注入所属插件自身的 **MCP 服务器**（`env`、`headers`、`args`，优先 `env`/`headers`）与**插件钩子**（`env`），禁止全量注入通用沙箱环境。
- API 读取 `secret: true` 字段仅返回脱敏状态（已配置/未配置及是否绑定环境变量），明文绝不出服务端。
- 携带 `${secret.<key>}` 的远程 URL 或请求头强制要求 `https://` 或回环 `localhost`（拒绝非回环明文 `http://`）。
- 子进程 `stdout`、`stderr` 与错误日志自动脱敏所有活跃密钥原文（长度 ≥ 8）及其 URL-encoded 变体。

### 5.3 `Managed Secret` 加密存储与主密钥

- 使用 Node 原生 `AES-256-GCM` 存入独立 SQLite 表，每行独立随机 IV，并将 `(scope, scopeId, canonicalId, key)` 绑定为 GCM AAD，杜绝跨插件或跨作用域密文重放。
- 通过薄接口 `MasterKeyProvider` 获取主密钥：优先读 `AIFY_SECRET_MASTER_KEY` 环境变量，未设则读写数据根下 `0600` 主密钥文件（二期可平滑支持 OS Keychain / Electron `safeStorage` re-wrap，同时保证 Web / CLI / Desktop 互切可用）。
- 每个密钥字段均可改由**操作者**绑定为本机环境变量名（如 `GITHUB_TOKEN`、`LINEAR_API_KEY`），硬黑名单禁止引用 `AIFY_PROVIDER_KEY_*`、`AIFY_SECRET_MASTER_KEY` 等宿主内部变量。

### 5.4 单一安装库与三层激活

- 每个托管**插件**或独立**源条目**在宿主 `Install Record` 中仅安装一份，不按 Bot 物理复制。
- **`Bot` 侧单一真相源**：`bot.plugins = { mode: "all" | "selected", installIds: string[], disabledInstallIds: string[] }`。
  - **默认 Bot** 默认 `mode: "all"`（跟进全局安装，支持单独禁用）。
  - 自定义 **Bot** 默认 `mode: "selected"` 且初始列表为空。
- `Install Record.defaultForAllBots` 仅保留单个布尔位（全局安装默认 `true`；指定 Bot 安装置 `false` 并直接写入对应 Bot 的 `installIds`，不维护第二份 `assignedBotIds`）。
- **Bot 管理**工具（`create-bot`、`update-bot`）严禁读写**托管密钥**或擅自为 **Bot** 启用**插件**。
- **侧边会话**与内置**子代理**继承父会话插件与配置；**委派 Bot** 沿用目标 **Bot** 的插件、配置与密钥，并叠加当前已信任项目的覆写。

### 5.5 三层合并、端点熔断与 `McpHost` 连接隔离

- 字段级浅合并优先级：`Project`（本机宿主覆写 > 仓库非敏感默认）> `Bot` > `Operator`。
- **托管密钥**永不落盘仓库，存于本机加密库并遵循同一 `Project > Bot > Operator` 覆盖顺序。
- **端点改写熔断密钥继承**：低层级覆写 `format: "url"` 字段时，立即停止继承高层级**托管密钥**，要求**操作者**在该层级确认或填写密钥。
- **`McpHost` 连接隔离**：按 `(canonicalServerId, effectiveConfigFingerprint)` 索引连接池——有效配置一致的会话共享 1 条连接；不同密钥或参数自动隔离为独立连接。
- **缺必填字段降级**：
  - fail-open 组件单独降级为 `needs-config`（绝不以空串硬启，不影响同包其他组件）。
  - fail-closed `PreToolUse`（`onError: "deny"`）保持拦截直至补齐或停用。
  - 保存配置/密钥后，`MCP 服务器` 因指纹变更走 `McpHost.reconcile` 切新连接，**插件钩子**在下一次**运行**生效。

### 5.6 `Project` 声明清单与 `Workspace Trust`

- **双通道**：
  1. 团队共享 `primaryDir/.aify-zero/plugins.json`（仅扫 `primaryDir`，不扫 `additionalDirs`，须过**工作区信任**）。
  2. 宿主本机项目插件绑定（存本地 SQLite，不改 Git 仓库，无需弹信任窗）。
- **`.aify-zero/plugins.json` 契约**：
  - `items`：外部 `canonicalId`（支持 SemVer 范围如 `^1.2.0` 或精确 pin，宿主本地仍锁不可变修订版）与 `./` 仓库内本地插件（`realpath` 严格位于 `primaryDir` 内）。
  - `config`：按 `canonicalId` 声明非敏感默认配置；检测到 `secret: true` 键时直接忽略并红字告警。
  - `registries`（可选）：仅作该项目局部解析的私有 `@namespace` 静态商店 URL，绝不写入全局且禁止覆盖 `@mcp`、`@official` 或宿主已配置同名 `@namespace`。
- **信任状态与 `dir-sha256` 重审**：
  - 按规范化 `primaryDir` 存于本机 SQLite（`untrusted` | `trusted` | `safe-mode`），仅存在需信任声明时按需弹窗；`Operator` 主动挂载的 `local-link` 免弹窗。
  - 未信任时拦截仓库级插件激活、MCP 服务器、插件钩子与仓库配置覆写；静态 `AGENTS.md` 与独立项目 **Skill** 保持现有可读行为。
  - 信任弹窗列出新增插件、仓库本地插件、私有源域名与配置覆写（高亮 `format: "url"` 字段）；点「信任并启用」后自动拉齐缺失外部插件，但绝不静默重启被**操作者**全局停用的插件。
  - 信任指纹覆盖 `.aify-zero/plugins.json` 及全部仓库本地插件整目录 `dir-sha256`；任意改动（如 `git pull`）立即令指纹失效并触发重审。
  - 无人值守运行（**自动化会话**）遇未信任或指纹过期项目自动降级为 `safe-mode`（跳过仓库插件与配置覆写）并通知**操作者**。

### 5.7 生命周期清理

- 停用插件、`local-link` 报错或切换 Git 分支暂时移除插件时，完整保留本机配置、**托管密钥**与 `${PLUGIN_DATA}`。
- 升级保留兼容配置、密钥与 `${PLUGIN_DATA}`；新版本废弃键标为已失效（不注入也不静默删除）；新增必填键触发 `needs-config`。
- 彻底卸载默认清理全层级配置与密钥（卸载确认框明示，并提供是否删除 `${PLUGIN_DATA}` 勾选）。删除 **Bot**（含软删）或移除 **Project** 立即级联清理对应作用域配置覆写、密钥覆写与**工作区信任**记录。

---

## 6. 同名冲突、遮蔽诊断、原子升级与故障隔离

### 6.1 `Skill` 主动覆盖与跨包自动消歧

- **`host` 主动覆盖**：`project host > bot host > operator host`；`host` 技能主动遮蔽同层及下层的一切托管来源（`registry`/`plugin`）与 `builtin`；任意非内置来源均遮蔽 `builtin`。
- **跨托管包自动消歧共存**：任意两个不同托管包（`plugin` vs `plugin`、`registry` vs `registry`、`plugin` vs `registry`）即使激活在不同作用域也绝不互相吞掉，而是确定性加前缀共存：
  - 未撞名：保持短名 `<skillName>`（`load-skill` 始终同时接受全限定名）。
  - `Plugin` 撞名：展开为 `<pluginName>:<skillName>`；若两个活跃插件连 `pluginName` 也撞名，自动升级为 `<canonicalId>:<skillName>`。
  - 独立 `registry` 撞名：条目短名等于 `skillName` 时简写为 `<canonicalId>`，否则 `<canonicalId>:<skillName>`。
- 提示词 `Available Skills` 与 `load-skill` 100% 一致：被 `host` 遮蔽的下层技能既不列出也无隐藏调用后门。

### 6.2 `MCP Server` 隔离、合规前缀与 `Allow Rule` 绑定

- 同 `canonicalId` 跨作用域叠加走三层配置合并（§5.5）与 `McpHost` 指纹隔离。
- 异身份 **MCP 服务器**绝不允许静默互相遮蔽。
- **合规插件 MCP 前缀生成**（对齐 `isValidMcpServerName`：≤ 32 字符、`[a-z0-9_-]`、禁 `.`、禁 `__`、禁结尾 `_`）：
  - 单服且 `serverKey === pluginName`：简写为 `<pluginSlug>`（工具名 `<pluginSlug>__<tool>`）。
  - 多服或不同键：`<pluginSlug>-<serverKey>`。
  - 超 32 字符或规整后撞名：确定性截断并附 4 位短哈希（`<slug>-a1b2`）。
- **`host` 与独立 `registry` MCP 撞名**：
  - `host` 同层重名沿用 ADR-0047 保存期硬拦截（`MCP_SERVER_DUPLICATE`）。
  - 安装独立 `registry` MCP 与全局冲突时，安装框提供可编辑的 `runtimeName`（默认建议如 `mcp-github`）存入唯一 `Install Record`。
  - 运行期跨作用域与 `host` MCP 撞名时绝不顶替 `host`，挂起冲突方报 `name-conflict` 并提供「改名 / 停用其一」。
- **`Allow Rule`（`kind: "mcp"`）双重防线**：
  - 新授予规则绑定 `serverIdentity`（`host:<serverId>` 或 `install:<installId>:<serverKey>`）；存量无 `serverIdentity` 的旧规则仅允许匹配 `Origin === "host"`。
  - 当 `transport.type`、远程 `url` 或 `stdio` `command` 变更时，由 `McpHost.reconcile` 同步失效关联**放行规则**。

### 6.3 `Plugin Hook` 排序与组件级开关

- 同包去重：同一 `canonicalId` 在多作用域同时启用时，按合并后配置仅执行 1 次，按最具体生效作用域归位。
- 确定性顺序（对齐**记忆快照**近因顺序）：`operator` -> `bot` -> `project`，同层内按 `canonicalId` 字典序 -> 清单声明顺序。
- 组件级全局总闸（`Install Record.disabledComponents`）：
  - 稳定键：`skill:<skillName>`、`mcp:<serverKey>`、`hook:<explicitId>`（无显式 `id` 时按 `(event, command, scriptPath)` 归一化短哈希，忽略普通 CLI 参数微调）。
  - 关闭 `onError: "deny"` 护栏须二次确认；同时提供「静音该插件全部 Hook」快捷开关。
  - 升级 Diff 若发现被静音的 Hook 键变化，明确提示且默认保持静音。
  - `operator` 层停用作为全局总闸（对齐 ADR-0087），仓库清单不得覆盖重启。

### 6.4 两级严重度与双视角诊断

- **中性提示**：`shadowed`（良性 `host` 或非内置覆盖）与 `disambiguated`（跨包自动前缀共存），展开显示获胜链与「停用本地覆盖」等快捷操作。
- **异常告警**：`name-conflict`、`quarantined`、`needs-config`、`circuit-open`，高亮展示并附一键化解动作。
- **双视角**：
  - **能力页面**全局视角（`operator` 遮蔽、包体健康、缺配置与熔断摘要）。
  - **Bot** / **Project** 设置与当前**会话**上下文生效视角（直接基于 `Host Assembly` 产出的当次真实装配清单）。

### 6.5 原子升级、租约安全懒回收与离线回滚

- **Staging 预检与原子切换**：隔离 staging 目录拉取 -> 校验 `integrity`、`manifestVersion`、`minHostVersion`、`registryDependencies` DAG 及已信任 `Project` 版本范围（联动升级的依赖一并 staging 校验）-> 单个 SQLite 事务切换 `activeRevision`；任一失败全盘中止，旧版纹丝不动。
- **升级安全 Diff 预览**：确认前高亮展示新增/变动的 MCP 命令或 URL、新增/变动的钩子（`event`/脚本/`onError`）、新增 `registryDependencies`、新增必填配置/密钥及受影响的已信任项目。
- **租约安全懒回收**：磁盘默认保留 `previousRevision`（1 个健康回滚槽），更老目录仅在无活跃**装配代际**持有**资源租约**时懒清理（或服务重启清理）。
- **双槽离线回滚与历史降级**：
  - 一键回滚在检查 `registryDependencies` 兼容性后离线原子交换 `activeRevision <-> previousRevision`（共享依赖超范围且无他包锁定时提供联动回滚，否则指明阻塞插件）。
  - 降级到磁盘已不存在的历史版本视为显式选版安装，走完整校验与安全 Diff，当前版本留入 `previousRevision`。
  - `${PLUGIN_DATA}` 原地不动；因保留废弃旧配置键，回滚自动恢复旧配置。升级后首次连接失败不做盲目自动回滚，而在横幅提供「重试 / 回滚上一版」。

### 6.6 包体隔离、指纹熔断与安全护栏逃生舱

- **`quarantined` 完整性损坏**：`managed-copy` 在安装、升级、启动、重载与首次拉起本地进程前核验 `integrity`；不匹配或缺失即置 `status: "quarantined"`，拒绝全部组件、保留配置与 `${PLUGIN_DATA}`，提供「按原 `pin` 重新拉取 / 回滚上一版」。
- **运行期熔断（绝不改写 `enabled` 开关）**：
  - 瞬时网络/远端超时标 `degraded`，下轮允许自动重试。
  - 确定性启动失败连续 **3 次**进入 `circuit-open`，严格按 `(canonicalServerId, effectiveConfigFingerprint)` 隔离（单项目填错配置不连累其他作用域）；修正配置（新指纹）、手动重试、OAuth 重授权、升级/回滚/重载或宿主重启时自动复位。
- **fail-closed 逃生舱**：`onError: "deny"` `PreToolUse` 钩子执行失败时坚持硬拦截，但必须亮明故障插件、钩子标识、stderr 摘要，并提供直达按钮：**回滚该插件 / 停用该护栏 / 一键禁用全部 Plugin Hook**。

---

## 7. 一期界面契约与二期扩展接缝

### 7.1 一期 `Capabilities Page`（`Drawer` 方案——`AIFY0-304`）

参考原型：分支 `prototype/aify0-304-plugin-ui`（`packages/ui/src/prototypes/plugins/capabilities-hub.stories.tsx`）。

- 沿用现有 `Skills` / `MCP Servers` 的全宽 `SettingGroup` 列表节奏：四元来源筛选、搜索、`Workspace Trust` 变更重审横条、行内四元来源与 `Local / Dev` 徽标、版本号、健康/隔离态、诊断计数与快捷升级/总开关。
- 点击任意插件行或「配置」打开右侧 `Sheet` 抽屉，承载 3 个标签页：
  1. **配置与密钥**：顶部 `Operator` / `Bot` / `Project` 作用域切换器、宿主原生扁平 `config` 表单（高亮本层覆写 + 一键「恢复继承」）、脱敏**托管密钥**写入 / 本机环境变量绑定、端点改写熔断密钥继承警示。
  2. **组件贡献**：列出 `Skill`、`MCP Server`、`Plugin Hook` 及二期声明、自动前缀原名标注与组件级全局总闸。
  3. **诊断与回滚**：「全部 / 全局视角 / 会话视角」过滤冲突与熔断修复、双槽离线回滚、原子升级与解除隔离。

### 7.2 二期接缝：`Bot Template` 与 `Automation Template`（`AIFY0-302`）

- **格式**：包内单文件 Markdown + YAML Frontmatter（`./templates/bots/*.md`、`./templates/automations/*.md`）或 `aify-plugin.json` `templates` 内联/引用 JSON，与独立商店 `RegistryItemKind: "template"`（`templateKind: "bot" | "automation"`）同构。可选 `./` 头像校验格式体积后拷贝至 `<botHome>/assets/`。
- **安全封顶**：
  - `Bot Template`：`defaultApprovalPolicy` 封顶 `"readonly"` / `"edit"`；`toolGroups` 为基于 `CUSTOM_BOT_TOOL_GROUPS` 的局部补丁且 `bots` 强制 `false`；禁用 `allowRules`、`sandbox`、`env`、`workspaceDir`、`defaultProjectId`、私有 `mcp.servers`、`delegation.mode: "all"` 与 `Memory`/`PINNED.md`；模型仅提供非绑定 `modelHint` + `defaultEffort`。
  - `Automation Template`：`prompt` ≤ 4000 字符；`recurrence`（`daily`/`weekly`/`interval >= 300s`）；`approvalPolicy` 封顶 `"readonly"` / `"edit"`；落库按 ADR-0031 自动冻结本机**时区**（显式声明时区则高亮二次确认）；单条预览确认在前提齐备时允许直接启用（缺配置或工作区未信任强制锁定暂停态），批量勾选导入默认暂停态。
- **导入与生命周期**：
  - 独立商店模板采用「即选即导入」，不占 `Install Record`，级联拉齐的 `registryDependencies` 记为 `installedBy: "operator"`；插件安装绝不静默创建实体。
  - 导入生成的 **Bot** 默认干净隔离（`plugins.mode: "selected"`、`skills.globalMode: "none"`、`mcp.globalMode: "selected"` 空列表），仅绑定 `installIds` 不拷贝文件。
  - `botTemplateId` 双向联动与同包多 Bot `delegateTemplateIds`（禁自委派、两阶段先建后连）默认通过 `templateProvenance` 识别并优先推荐复用已有 **Bot**。
  - 可选扁平非敏感 `inputs` 在导入时仅精确替换已声明 `{{inputs.<key>}}`（严禁 `${secret.*}` 进入提示词）。
  - 一次性拷贝脱钩并记录 `templateProvenance`（`sourceCanonicalId`、`templateId`、`importedVersion`、`importedDigest`、`importedAt`、`importedInputs`），支持插件升级时原地 Diff 按字段吸收；卸载绝不删除已导入实体（提供可选暂停受影响启用中 **Automation**）；仓库本地模板未信任时隐藏，信任后导入预填 `defaultProjectId`/`projectId`。

### 7.3 二期接缝：UI 插槽、外部 `Theme` 与 `Plugin View` / `Sandbox Proxy`（`AIFY0-300`、`AIFY0-304`）

参考原型：`packages/ui/src/prototypes/plugins/plugin-view.stories.tsx`（`Framed + Dock (Plan A)`）。

- **插槽清单（3+1）**：
  1. 对话内工具卡片（过审后挂载）。
  2. 按活跃会话作用域过滤的 `Session Panel` 标签。
  3. 独立主视图页（`ui.pages`，`HIDES_SESSION`，与 `/automations`、`/capabilities` 一致，切入时隐藏而不卸载当前会话）：仅限已启用的全局（`operator` 作用域）插件声明，安装启用后默认直接出现在侧边栏独立可折叠插件区（绝不混入会话列表），点击时才懒加载沙箱，支持**操作者**将其 **Pin 到顶部导航**或**隐藏**；插件禁止在启动时强制打开页面。
  4. 按需 `fullscreen`。
     设置表单锁死宿主原生渲染（无 `/settings` iframe）。
- **外部 `Theme`**：
  - `aify-plugin.json` `themes`：`Array<{ id, displayName, modes: ("light"|"dark")[], file: "./themes/<id>.css", syntax?: { light?, dark? } }>`（商店散件 `kind: "theme"` 的 JSON `cssVars` 安装时归一化）。
  - 仅放行 `--aify-*` **主题令牌**与内置语法预设名，彻底禁止任意选择器、`[data-part]`、`@import`、外部 `url()` 与布局属性；宿主校验并重编译限定在 `[data-theme="<canonicalThemeId>"]` 下且复用对比度底线检查。
  - 仅归属 `Operator` 全局外观（不入 `Bot`/`Project` 作用域）；编译产物（~2–3 KB）+ `modeLock` + 版本哈希写入 `localStorage`，在 `apps/web/index.html` 同步注入 `<style id="aify-ext-theme">` 实现零闪烁；`local-link` 主题保存即热替换；卸载/失败静默回退 `system`。
- **统一 SEP-1865 桥接与 `Sandbox Proxy`**：
  - 单一标准协议 **MCP Apps（SEP-1865 `2026-01-26`）** JSON-RPC 2.0 over `postMessage`（零私有 SDK），同时承接 `ui://`（`McpHost.readResource`）与包内静态 `./ui/<view>/index.html`。
  - `ui.toolViews`：`Array<{ id, title, server, tools: string[], entry: "./ui/..." | "ui://...", csp?, permissions?, prefersBorder? }>`（包装插件显式声明优先于原服务器 `_meta.ui.resourceUri`）。
  - `ui.panelTabs`：`Array<{ id, title, icon?, server?, entry: "./ui/..." | "ui://...", csp?, permissions? }>`（`icon` 仅限宿主内置白名单图标名）。
  - `ui.pages`：`Array<{ id, title, icon?, server?, entry: "./ui/..." | "ui://...", csp?, permissions? }>`（`icon` 仅限宿主内置白名单图标名；仅限 `operator` 全局插件；点击时在主内容区以 `HIDES_SESSION` 懒加载）。
  - **双形态零额外端口 `Sandbox Proxy`**：桌面端 `aify-sandbox://<canonical-hash>/`（`nodeIntegrationInSubFrames: false`）；Web 默认单端口不透明沙箱（`<iframe sandbox="allow-scripts">`，绝不加 `allow-same-origin`，一次性渲染票据，`Content-Security-Policy: sandbox allow-scripts; default-src 'none'; ...`），配置 `AIFY_SANDBOX_ORIGIN` 时升级为完整双 iframe 代理；绝不放宽 `HtmlPreview`（`PREVIEW_CSP`）。
  - **卡片生命周期（`Framed + Dock`）**：过审后挂载；单回合最多 1 个活内联 iframe（多工具分段标签切换，限高 `420px`，清晰宿主顶栏）；切入 `Session Panel` 后原地折叠为单实例状态条；`IntersectionObserver` + 单会话 4–6 个活跃上限；`availableDisplayModes: ["inline", "fullscreen"]`。
  - **5 道桥接安全护栏**：
    1. `tools/call`：仅限同插件/显式依赖 MCP 服务器 + `_meta.ui.visibility` 校验 + 完整**审批策略** / `McpApprovalAdapter` / **放行规则** / **插件钩子**管线。
    2. `ui/message`：无损 `Composer` 预填（≤ 16 KB，仅活跃会话内视图；有未发草稿时弹出「追加 / 替换草稿 / 忽略」条绝不覆盖，严禁自动发送；脱离会话的独立 `ui.pages` 拒绝调用）。
    3. `ui/update-model-context`：尾部附在最新用户消息后（保前缀缓存；单视图 ≤ 8 KB、单会话 ≤ 24 KB；`Context Breakdown` 可见可清空；脱离会话的独立 `ui.pages` 拒绝调用）。
    4. `ui/open-link` 与 `permissions`：仅 `http(s)://` + 用户手势；仅按声明+手势开放 `clipboardWrite`，硬禁 `camera`/`microphone`/`geolocation`。
    5. 防外泄 + 防 SSRF 域名门控：硬禁宿主源、本地 `/api` 与非匹配回环/内网 `connectDomains`；静态 `./ui/` 默认零外联（外域在安装/信任窗审查）；动态 `ui://` 仅自动信任所属远程 HTTPS MCP 同源，任何第三方 `connectDomains`/`resourceDomains`/`frameDomains` 走卡片顶栏显式授权条。
  - **旁路懒加载快照与文本降级**：转录只存文本摘要 + 轻量 `uiRef`，原始 `CallToolResult`（≤ 1 MB）按 `snapshotId` 旁路懒拉并随会话删除级联清理；四类场景（普通工具、已卸载/停用/隔离回放、拉取/CSP/崩溃含重试、用户切「原始文本」）无损降级为 `FallbackToolStep`；`ExtensionStepView` 继续专供内核 `Extension`。

---

## 8. 数据模型、模块边界与一期实现切片建议

### 8.1 SQLite 表结构增量（`packages/db`）

- `plugin_install_record`：`install_id`（PK）、`canonical_id`（唯一）、`kind`、`format`、`source_json`、`pin_json`、`active_revision`、`previous_revision`、`install_mode`、`local_path`、`runtime_name`、`enabled`、`default_for_all_bots`、`disabled_components_json`、`installed_by`、`dependents_json`、`status`、`error_summary`、`installed_at`、`updated_at`。
- `plugin_registry_source`：自定义 `@namespace` / Skill / Git / 本地注册源配置，以及内置预设源（`@skills`、`@mcp`、`@official`）启停覆盖状态。
- `plugin_config`：`(scope, scope_id, canonical_id, key)` 复合主键、`value_json`、`updated_at`。
- `plugin_managed_secret`：`(scope, scope_id, canonical_id, key)` 复合主键、`mode`（`encrypted` | `env`）、`ciphertext_blob`、`iv_blob`、`auth_tag_blob`、`env_var_name`、`updated_at`。
- `workspace_trust`：`primary_dir`（PK，规范化路径）、`state`（`untrusted` | `trusted` | `safe-mode`）、`fingerprint`、`reviewed_summary_json`、`updated_at`。
- 存量表变更：
  - `bots`：新增 `plugins_json`（`{ mode, installIds, disabledInstallIds }`）。
  - `mcp_allow_rules`（或对应放行规则存储）：新增可空列 `server_identity`（存量 `NULL` 仅匹配 `Origin === "host"`）。

### 8.2 包级模块边界

| 包                 | 职责                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`  | `PluginManifest`、`ConfigFieldSpec`、`RegistryItem`、`CapabilityOrigin`、`CapabilityScope`、`InstallRecord`、诊断与通信契约 Schema                                                                                                                                                                                                                                |
| `packages/db`      | 安装记录、注册源、配置、加密密钥、工作区信任、Bot 插件选择与 `serverIdentity` 放行规则迁移与仓储                                                                                                                                                                                                                                                                  |
| `packages/sandbox` | `Sandbox.exec` `stdin` 管道支持、`abortSignal` 进程树终止、插件修订版 `readOnlyDirs` 与 `${PLUGIN_DATA}` 挂载                                                                                                                                                                                                                                                     |
| `packages/agent`   | `PluginHookExtension`（5 事件、原生 `matcher`、单向收紧、`resolveCallDecision` `ask` 升级、`additional_context` 上限、fail-open 3 次静音与 fail-closed 逃生）、`Skill` 优先级与自动消歧、`Allow Rule` `serverIdentity` 校验                                                                                                                                       |
| `packages/server`  | 清单解析与 `agent-plugins.org` 适配器、`Registry` 服务（4 适配器 + 索引缓存）、`InstallManager`（staging、原子切换、租约安全回收、回滚、`local-link` 监听、隔离）、`SecretManager`（AES-256-GCM+AAD、`MasterKeyProvider`、日志脱敏）、`WorkspaceTrustService`、`HostAssembly` 三层合并与诊断、`McpHost` 指纹连接池 + 传输变更失效放行规则 + 熔断器、HTTP/RPC 路由 |
| `packages/ui`      | `Capabilities Page` `Plugins` 分组 + `Drawer`（配置与密钥、组件贡献、诊断与回滚）、`Skills`/`MCP Servers` 四元来源与只读插件归属、`Workspace Trust` 弹窗与重审横条、全局 Plugin Hook 紧急开关、Bot/Project/Session 上下文诊断视图                                                                                                                                 |

### 8.3 一期推荐实现切片

1. **切片 1——清单、账本与本地直连**：`aify-plugin.json` v1 解析器、`agent-plugins.org` 兼容适配器、路径包含校验、`plugin_install_record` 表、不可变 `Install Revision` 目录布局及 `local-link` 加载与热重载。
2. **切片 2——多源 `Registry` 与依赖安装器**：4 类注册源适配器、离线索引缓存、`registryDependencies` DAG 展开与引用计数、散装 `Skill` / `MCP Server` 安装与 `runScripts: false` 锁版。
3. **切片 3——配置、`Managed Secret`、`Capability Scope` 与 `Workspace Trust`**：扁平配置 Schema、`SecretManager`（AES-256-GCM+AAD + 环境变量绑定 + 脱敏）、三层合并、端点改写密钥熔断、`Bot.plugins`、`primaryDir/.aify-zero/plugins.json` 及带 `dir-sha256` 与无人值守安全模式降级的 `Workspace Trust`。
4. **切片 4——`McpHost` 隔离、`Skill` 消歧与 `Allow Rule` 加固**：`(canonicalServerId, effectiveConfigFingerprint)` 连接池、合规插件 MCP 前缀、`Skill` 主动覆盖 vs 自动消歧、`Allow Rule` `serverIdentity` 绑定与传输变更失效、强制默认 `deferred` `Tool Catalog` 与按指纹隔离熔断器。
5. **切片 5——`Plugin Hook` 运行时**：`Sandbox.exec` `stdin`/取消管道、`PluginHookExtension`（5 事件、原生 `matcher`、单向收紧、`ask` 升级、`additional_context` 事件日志重放与上限、fail-open 静音、`onError: "deny"` 逃生舱、全局紧急开关）。
6. **切片 6——原子升级、回滚、隔离与诊断**：staging 预检、安全变更 Diff 预览、租约安全懒回收、双槽离线回滚、`quarantined` 完整性硬隔离、组件级 `disabledComponents` 及全局/会话双视角诊断载荷。
7. **切片 7——一期 UI（`Capabilities Page` `Drawer`、`Workspace Trust` 与上下文视图）**：落地 `AIFY0-304` 选定的 `Drawer` 界面、注册源浏览安装框、卸载依赖清理确认框、`Workspace Trust` 弹窗及 Bot/Project/Session 诊断视图。
