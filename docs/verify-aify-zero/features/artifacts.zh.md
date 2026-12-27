# 产出文件与交互式产物

> 中文副本。以 [`artifacts.md`](./artifacts.md) 为准。

Aify Zero 将静态文件交付与交互式创意产物拆分为两层：

- **产出文件（Outputs）**（内核 **Deliverable**，工具为 `present-deliverable`）：常驻的静态文件和文件包（9 个稳定 OS 分类：`image`、`audio`、`video`、`document`、`spreadsheet`、`presentation`、`code`、`bundle`、`file`），在 **Outputs** 和 **Files View** 中共享同一套扩展名/MIME **Viewer Registry**。
- **产物（Artifacts）**（官方内置插件 `@aify/artifacts`，工具为 `present_artifact`）：可关闭、可替换的交互式 React（`react-v1`）和 `@ui-sdk/web` HTML 应用，支持 `aify-view` 内嵌、不可变版本、按需启用的 `window.aify.storage`、Fork 写时复制隔离和单文件 `.html` 导出。第二轮增加了图钉批注、实时模型上下文、受控 AI 补全、离线 `.html` 导出和 `ui.fileViewers`。

## 子特性

### 产出文件与共享查看器

- 调用 `present-deliverable` 的回答会显示 **Output Strip**（带 `v<n>` 徽标）。点击卡片会切到 **Outputs View** 并高亮对应行；点击该行会打开并列的产出详情标签。
- **Outputs View** 和 **Files View** 共享同一套 **Viewer Registry**：单图/多图画廊、HTML5 音频、视频、PDF、Markdown、CSV/TSV 表格、经宿主 Sandbox Proxy 渲染的只读静态 HTML（`sandbox="allow-scripts"`，禁用 `allow-same-origin`）、代码视图和通用下载卡片。
- 关闭 `@aify/artifacts` 后，它的工具、`artifacts` Skill、`Artifacts` 面板标签和侧栏 `Artifacts` 库页面会隐藏，内核 **Outputs** 仍可正常使用。
- `@aify/artifacts` 在 `/api/plugin-sandbox/builtin-assets/@aify/artifacts/` 下提供预打包的离线 `react-v1` 和 `@ui-sdk/web` 资源，并强制执行 `untrusted-content` CSP（`connect-src 'none'`）。

### 产物与工作台

- 交互式产物通过 `capabilities: ["storage"]` 按需开启持久化 JSON 存储。Fork 会话只读继承父会话产物与存储，并在写入时执行写时复制。
- 行内预览壳就是回复里的卡片。**Artifacts** 工作台是会话面板标签：它列出本会话的产物、打开某个版本，并提供与行内预览相同的批注和导出操作。侧栏 **Artifacts** 库页面列出跨会话的产物。

### 第二轮交互

- **图钉批注**同时存在于行内预览和工作台。在批注模式下点击元素会选取锚点并打开批注输入框；`Add pin` 或 Enter 才会创建编号图钉，记录 CSS 选择器、短引文和百分比坐标。图钉属于一个 `(sessionId, artifactKey, revision)`；Fork 继承祖先图钉，并在修改时写入自己的副本。图钉的状态可以是待处理、已发送或已解决。**Send to chat** 只通过 `ui/message` 成批发送待处理图钉，用 `<artifact_pin_feedback>` 和 `<pin_target>` 包住选择器、引文和坐标，并把它们标为已发送。它只填充输入框草稿，不发送消息。刷新后已发送图钉保持已发送，下一批不会再包含它们。
- **实时模型上下文**让产物把当前状态提供给下一轮模型。`window.aify.setContext(value)` 优先级最高；其次是 `@ui-sdk/react/agent` 的快照和订阅层；最后是原生 DOM 收集器，它读取可见表单值、活动项、可见标题和滚动百分比，但跳过密码、隐藏/文件输入、`data-agent-secret` 和 `data-agent-hidden`。宿主只在用户交互后、视图可见时接受更新，并对每个视图做 500 毫秒节流。单条上限 8 KB，会话上限 24 KB，超出时淘汰最久未更新的条目。
- **受控 AI 补全**同时要求 Plugin View 的 `aiComplete` 权限和产物版本的 `capabilities: ["ai"]`。`window.aify.ai.complete(input)` 及其别名 `window.claude.complete(input)` 请求可信宿主。首次调用在宿主弹出 **Allow AI completions?**，显示模型和额度。取消会拒绝调用；**Allow AI** 返回文本；授权栏显示用量，**Revoke** 会让下一次调用重新询问。额度是输入 16 KB、输出 2048 tokens、每分钟 10 次、每个 `(sessionId, canonicalId, scopeKey)` 50 次（`scopeKey` 为 `artifactKey` 或 `viewId`）、每个会话 1 个并发调用。补全使用会话的 Bot 模型或全局默认模型。独立库页面拒绝 AI 补全。
- **离线 HTML 导出**是行内预览、工作台和库中默认的 **Export .html**。文件内包含预转译的 React 或本地 `@ui-sdk/web` 资源，可在断网的 `file://` 下渲染，且不发出 `http(s)` 请求。**CDN .html** 是更轻的次要导出；**Raw** 返回源码。数据复选框在行内预览里叫 **Data**，在工作台和库里叫 **Include data**；它只在产物支持存储时出现。
- **`ui.fileViewers`** 让已安装插件按扩展名和 MIME 声明文件查看器。Viewer Registry 先选最长扩展名（`.slides.md` 先于 `.md`），再看 MIME。有匹配插件时，专用内置查看器旁出现 **Open with**；内置只有通用下载卡或代码视图时，插件成为默认。Files View 的行号链接默认使用内置查看器；`Open with` 仍可切到插件。选择按扩展名存入 localStorage。文件查看器票据只绑定一个已授权文件，并通过 `/__file` 提供；`ui/notifications/file-opened` 给出文件名、路径、媒体类型、字节数和 URL。禁用插件后恢复内置视图并移除切换器。
- **可见性与隔离**：隐藏但保持挂载的 Plugin View 会拒绝桥接操作，包括工具调用、`ui/message`、上下文更新、AI 调用、显示模式请求、下载、外链和剪贴板写入。文件票据只服务绑定的文件。`untrusted-content` 视图的 `connect-src` 只允许该票据的 `/__file`；`plugin` 信任视图还可允许已批准的域名或服务源。

## 人以什么路径到达（用户视角）

启动 `artifacts-and-deliverables` 现场并打开登录链接，创建一个指向 `.e2e/verify/current.json` 中 `projectDir` 的项目，然后新建会话。现场只创建 `notes.md`，所以在验证 Outputs 前要把 `sales.csv`、`briefing.mp3`（一小段 MPEG 帧）和 `report.html` 放进 `projectDir`。

- 验证 **Outputs**：发送 `Create static outputs`，打开 `Files` → `Outputs`，依次查看 `.csv` 表格、`.mp3` 播放器和只读 `.html` 报告。
- 验证 **@aify/artifacts**：再发送 `Build habit tracker artifact`，操作内嵌的 `aify-view` 卡片。点击 `Comment`、选择一个元素并添加图钉即可查看预填路径。刷新页面确认存储持久化，点击 `Export .html`，或执行 Fork 验证写时复制隔离。
- 验证 **工作台**：打开 `Files`，在新建标签选择器里选 `Artifacts`（已有其他标签时则用 `Add a tab` → `Artifacts`）。点击产物行打开对应版本。
- 验证**文件查看器**：打开 `Capabilities` → `Local link`，链接 `e2e/fixtures/file-viewer-plugin`。第二轮 E2E 会写入 `deck.slides.md` 并发送 `Present slides deck`，再在 Outputs 和 Files View（`Add a tab` → `Files` → `deck.slides.md`）使用 **Open with**。手工现场需要在项目里准备可呈现的匹配文件；共用第一轮现场不会创建它。夹具查看器读取 `/__file` 后显示 `Slides Fixture`。手工禁用时走 `Capabilities` → `Plugins`，选择 `File Viewer Fixture`，禁用后刷新。
- 共用 `artifacts-and-deliverables` 现场不会生成带 `ai` 的产物，也没有实时上下文下一轮的剧本。这些路径和文件查看器夹具使用自包含的第二轮 E2E。
- 验证解耦：在能力页禁用 `builtin:@aify/artifacts` 并刷新页面，确认 `Outputs` 仍可见而 `Artifacts` 已隐藏。

## 怎么驱动

手工现场与体检：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifacts-and-deliverables
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

可重复的浏览器证据会自己启动 API、网页服务和假供应商，不使用 `scene.ts` 记录的现场：

```bash
TMPDIR=/private/tmp vp run e2e e2e/artifacts-wave2.e2e.ts
TMPDIR=/private/tmp vp run e2e e2e/artifacts-and-deliverables.e2e.ts
```

`drive.ts` 没有映射这个特性。请手工走现场，或使用这两条 E2E。要保留成功运行的 trace、截图和现场，设置 `E2E_KEEP_ARTIFACTS=1`。只跑一条：

```bash
TMPDIR=/private/tmp E2E_KEEP_ARTIFACTS=1 vp exec playwright test \
  --config e2e/playwright.config.ts e2e/artifacts-wave2.e2e.ts \
  --grep "sends live Artifact context"
```

常用选择器：

- Outputs 标签面板：`getByRole("tabpanel", { name: /Outputs/u })`。
- 列表行：`[data-part="deliverable-list"] button`。
- 详情视图：`[data-part="deliverable-detail"]`。
- Output Strip：`[data-part="deliverable-strip"]`。
- 只读静态 HTML iframe：`[data-part="deliverable-html-frame"]`。
- 插件视图 iframe：`[data-part="plugin-view-iframe"]`；工作台 iframe 的标题是 `Artifacts`；打开的产物预览 iframe 使用产物标题。
- 图钉控件：`Comment`、`Comment (n)`、占位符 `Describe what to change here...` 的输入框、`Add pin` 和 `Send to chat (n)`。
- 输入框预填条：`[data-part="plugin-view-prefill-bar"]`，带 `Replace`、`Append` 和 `Dismiss`。
- AI 授权：`[data-part="plugin-ai-consent-dialog"]`，带 `Cancel` 和 `Allow AI`；授权栏 `[data-part="plugin-ai-grant-bar"]`，带 `Revoke`。
- 文件查看器切换器：`[data-part="file-viewer-open-with"]`，带 `Built-in` 和插件查看器标题。夹具查看器 iframe 标题是 `Slides Fixture`。

### 证据

第二轮 E2E 是可重复证据。每条用例都启动自己的现场，并断言一个出错时会改变的观察：

- **图钉与预填**：添加第一个图钉后，已有草稿保持不变，用户消息数仍为 1；选择 Replace 后只有一组边界标签，内含选择器、引文和百分比坐标。图钉正文注入闭合和开标签时会被清理：原始载荷不存在，边界标签仍只有一组。刷新后发送状态仍保留。工作台批次再添加两个待处理图钉，只发送这两个；先前已发送的图钉不在其中。工作台输入框只在进入批注模式并点击元素后出现；Enter 和 `Add pin` 都会提交，随后输入框消失。
- **实时上下文**：填写输入框后，用例等待 `POST /api/rpc/plugin/canvas/updateModelContext` 返回成功。下一轮假模型只有在提示词包含该值时才回答 `Context received: context-proof-77.`；回退回答是 `Context missing.`。
- **AI 授权**：弹窗位于顶层宿主文档，不在沙箱内。取消会显示拒绝；允许返回假模型文本并显示 `AI enabled (1/50 calls)`；撤销移除授权，下一次调用重新询问。独立库路径返回禁用补全的错误。
- **离线导出**：默认 `Export .html` 下载后，用断网的新浏览器上下文从 `file://` 打开。React 计数器从 0 变成 1，收集到的 `http(s)` 请求列表为空。
- **文件查看器**：Outputs 和 Files View 各发出一次 `GET .../__file`，返回 200 和文件正文。切到 `Built-in` 后夹具 iframe 消失。禁用夹具并刷新后，`Open with` 消失，内置 Markdown 内容仍在。
- **第一轮**：`artifacts-and-deliverables.e2e.ts` 覆盖静态 Outputs、只读 HTML 沙箱、存储持久化、Fork 写时复制，以及禁用后 `Artifacts` 面板标签消失而 Outputs 保留。禁用后的隐藏工具、Skill 和库页面由服务端测试覆盖。

浏览器用例证明原生输入上下文同步和下一轮送达；`setContext`、agent 快照、密钥过滤和节流重试由单元测试覆盖。浏览器用例证明授权弹窗文案、拒绝/允许/撤销和独立库拒绝；额度耗尽、并发、缺少权限和 16 KB 输入上限由单元测试覆盖。隐藏视图桥接守卫只有单元测试；第二轮 E2E 不会挂载隐藏标签。

`E2E_KEEP_ARTIFACTS=1` 会把 trace 和截图留在 `.e2e/results/`，把现场留在 `.e2e/runs/`。手工证据放在 `.e2e/verify/evidence/<时间戳>/`。通过项必须写明：行为消失时，哪个观察会改变。

## 容易踩的点

- 直接请求 `/api/deliverable/.../*.html` 会按设计省略 `allow-scripts`（`sandbox; default-src 'none'; ...`）。可渲染的静态 HTML 和交互式产物都经过带 `connect-src 'none'` 的 `/api/plugin-sandbox/render/:ticket`。
- `@aify/artifacts` 内部的嵌套 `srcdoc` iframe 依赖 Sandbox Proxy 路由注入的 `<meta name="aify-builtin-assets">` 标签来解析离线 `react-v1` 资源地址。
- 当前 `DELIVERABLE_UI_FEATURES` 暂时隐藏了 `Archive`、`Restore to workspace`、独立页面入口和版本胶囊，但后端路由与单元测试仍保留。
- 现场只创建 `notes.md`。`Create static outputs` 需要 `projectDir` 里有三个夹具文件；因为剧本按顺序消费规则，要先发 Outputs 的那句话，再发 `Build habit tracker artifact`。
- 产物沙箱没有 `allow-forms`。图钉通过可见按钮或 Enter 提交，不走原生表单提交。
- 图钉文本是用户反馈。输入框必须把 `<artifact_pin_feedback>` 和 `<pin_target>` 当字面文本保留；不要让预填文本经过 HTML 解析器。
- 隐藏但保持挂载的视图不能预填、更新上下文、使用 AI、调用工具、打开外链、下载文件或写剪贴板。
- 实时上下文在交互前不存在，而且有节流。手工验证时要等上下文请求结束后再发送下一句话。密码、文件、隐藏和标记为密钥的字段不会进入原生快照。
- AI 调用前需要有 Bot 模型或全局默认模型。第二轮 E2E 通过 `/api/rpc/setting/update` 设置 `defaultModel`。即使是带 `ai` 的产物，独立库页面也没有 AI 补全路径。
- `Export .html` 才是离线文件；`CDN .html` 不是，其 React 路径引用 CDN 地址。零请求结论只对简单的 React 计数器夹具成立。导出器会内联预打包和本地资源，但不会移除作者 HTML 或代码里的任意外部 URL。每个导出产物都要单独检查。
- `fileViewers` 夹具只用于测试。通过 `Local link` 链接 `e2e/fixtures/file-viewer-plugin`；禁用它并刷新即可看到回退。专用内置查看器（例如 Markdown）仍是默认，插件通过 **Open with** 选择。
- 页面刷新后，`Files` 会打开新建标签选择器。直接选 `Artifacts`；只有已有其他面板标签时才会出现 `Add a tab`。
- 图钉正文带边界标签时会被清理。证据是 Replace 后只有一组边界标签且原始载荷不存在，不是声称用户文本原样保留。
- 输入框为空时会直接填入，不出现预填条。要看到 `Replace` 和 `Append`，先输入草稿。`Send to chat` 在 `ui/message` 被接受时就把图钉标为已发送，早于用户真正发送。`Dismiss` 只丢弃待处理预填，不会把那些图钉重新打开。
- 工作台批注输入框在进入批注模式并点击元素前不存在；`Add pin` 或 Enter 提交后输入框再次消失。
