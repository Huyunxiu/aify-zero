# 产出文件与交互式产物

> 中文副本。以 [`artifacts.md`](./artifacts.md) 为准。

Aify Zero 将静态文件交付与交互式创意产物拆分为两层：

- **产出文件（Outputs）**（内核 **Deliverable**，工具为 `present-deliverable`）：常驻的静态文件和文件包（9 个稳定 OS 分类：`image`、`audio`、`video`、`document`、`spreadsheet`、`presentation`、`code`、`bundle`、`file`），在 **Outputs** 和 **Files View** 中共享同一套扩展名/MIME **Viewer Registry**。
- **产物（Artifacts）**（官方内置插件 `@aify/artifacts`，工具为 `present_artifact`）：可关闭、可替换的交互式 React（`react-v1`）和 `@ui-sdk/web` HTML 应用，支持 `aify-view` 内嵌、不可变版本、按需启用的 `window.aify.storage`、Fork 写时复制隔离和便携 `.html` 导出。

## 子特性

- 调用 `present-deliverable` 的回答会显示 **Output Strip**（带 `v<n>` 徽标）。点击卡片会切到 **Outputs View** 并高亮对应行；点击该行会打开并列的产出详情标签。
- **Outputs View** 和 **Files View** 共享同一套 **Viewer Registry**：单图/多图画廊、HTML5 音频、视频、PDF、Markdown、CSV/TSV 表格、经宿主 Sandbox Proxy 渲染的只读静态 HTML（`sandbox="allow-scripts"`，禁用 `allow-same-origin`）、代码视图和通用下载卡片。
- 关闭 `@aify/artifacts` 后，它的工具、`artifacts` Skill、`Artifacts` 面板标签和侧栏 `Artifacts` 库页面会隐藏，内核 **Outputs** 仍可正常使用。
- `@aify/artifacts` 在 `/api/plugin-sandbox/builtin-assets/@aify/artifacts/` 下提供预打包的离线 `react-v1` 和 `@ui-sdk/web` 资源，并强制执行 `untrusted-content` CSP（`connect-src 'none'`）。
- 交互式产物通过 `capabilities: ["storage"]` 按需开启持久化 JSON 存储。Fork 会话只读继承父会话产物与存储，并在写入时执行写时复制。

## 人以什么路径到达（用户视角）

启动 `artifacts-and-deliverables` 现场并打开登录链接，创建一个指向 `.e2e/verify/current.json` 中 `projectDir` 的项目，然后新建会话。

- 验证 **Outputs**：发送 `Create static outputs`，打开 `Files` → `Outputs`，依次查看 `.csv` 表格、`.mp3` 播放器和只读 `.html` 报告。
- 验证 **@aify/artifacts**：发送 `Build habit tracker artifact`，操作内嵌的 `aify-view` 卡片；刷新页面确认存储持久化，导出 `.html`，或执行 Fork 验证写时复制隔离。
- 验证解耦：在能力页禁用 `builtin:@aify/artifacts` 并刷新页面，确认 `Outputs` 仍可见而 `Artifacts` 已隐藏。

## 怎么驱动

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifacts-and-deliverables
```

对应无头 E2E 用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/artifacts-and-deliverables.e2e.ts
```

常用选择器：

- Outputs 标签面板：`getByRole("tabpanel", { name: /Outputs/u })`。
- 列表行：`[data-part="deliverable-list"] button`。
- 详情视图：`[data-part="deliverable-detail"]`。
- Output Strip：`[data-part="deliverable-strip"]`。
- 只读静态 HTML iframe：`[data-part="deliverable-html-frame"]`。
- 插件视图 iframe：`[data-part="plugin-view-iframe"]`。

## 容易踩的点

- 直接请求 `/api/deliverable/.../*.html` 会按设计省略 `allow-scripts`（`sandbox; default-src 'none'; ...`）。可渲染的静态 HTML 和交互式产物都经过带 `connect-src 'none'` 的 `/api/plugin-sandbox/render/:ticket`。
- `@aify/artifacts` 内部的嵌套 `srcdoc` iframe 依赖 Sandbox Proxy 路由注入的 `<meta name="aify-builtin-assets">` 标签来解析离线 `react-v1` 资源地址。
- 当前 `DELIVERABLE_UI_FEATURES` 暂时隐藏了 `Archive`、`Restore to workspace`、独立页面入口和版本胶囊，但后端路由与单元测试仍保留。
