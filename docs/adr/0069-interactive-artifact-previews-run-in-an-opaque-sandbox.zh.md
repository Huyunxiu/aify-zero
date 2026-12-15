# 交互式产物预览运行在不透明沙箱中

> 中文副本。以 [`0069-interactive-artifact-previews-run-in-an-opaque-sandbox.md`](./0069-interactive-artifact-previews-run-in-an-opaque-sandbox.md) 为准。

工作区字节路由（`/api/workspace/file`）强制携带 `Content-Security-Policy: sandbox; default-src 'none'`，
以防任意 HTML 或 SVG 在 API 同源下执行脚本。而交互式 HTML 与 Generative UI **Artifact** 需要执行
脚本、加载样式、读取包内同级资源与只读外部库（例如 CDN 图表或样式脚本），同时绝不能访问主应用
DOM、本地存储的访问令牌或鉴权 `/api` 接口。

交互式 **Artifact** 预览运行在拥有不透明源的 `<iframe sandbox="allow-scripts">` 中，绝不授予
`allow-same-origin`。服务端提供专用只读字节路由 `GET /api/artifact/:sessionId/:revisionId/*`，
按 `(sessionId, revisionId, relativePath)` 校验数据库白名单并输出不可变对象：携带
`X-Content-Type-Options: nosniff`、`Cache-Control: private, max-age=31536000, immutable`、
不带凭据的 `Access-Control-Allow-Origin: *`、允许包内资源与只读 `https:`/`data:`/`blob:` 且禁止
表单外发（`form-action 'none'`）的预览 CSP，以及支持视频平滑拖动的 HTTP `Range`（`206 Partial Content`）
分段流响应。`/api/workspace/file` 的严格 CSP 保持不变。

`Artifacts View` 负责会话产物清单与版本控制，并与 `Files View` 共享富媒体预览渲染器。assistant
回合底部的 `Artifact Strip` 负责露出新增或更新的产物，不自动打开已收起的右侧面板；若 `Artifacts View`
本就处于打开状态，则自动跟随最新提交的版本。V1 在应用内直接渲染六类浏览器原生格式（图片/SVG 图集、
带预览/源码切换的交互式 HTML、视频、Markdown、PDF、CSV），Office 文档（`.pptx`、`.docx`、`.xlsx`）
保留完整版本化卡片，支持下载与桌面端本机应用打开。

## 考虑过的选项

- **放宽 `/api/workspace/file` 的 CSP**：会削弱从 `Files View` 打开任意工作区 HTML/SVG 的安全边界。
- **给预览 iframe 增加 `allow-same-origin`**：会让生成脚本直接读取主应用存储（含访问令牌）并调用
  本地鉴权接口。
- **彻底屏蔽外部 CDN 请求**：迫使 Generative UI 页面只能内联完整库代码，图表与排版表现受限。
- **V1 内置重型 Office 解析渲染器**：引入体积庞大的依赖且复杂版式极易走样。
- **每次产出都强制弹出右侧面板**：在纯代码或纯文字对话中会频繁打断操作者视线。

## 后果

- 预览 HTML 完全无法触及本地访问令牌与鉴权 `/api` 路由。
- `/api/workspace/file` 的 `default-src 'none'` 安全边界保持原样，不发生回退。
- 视频预览可通过 HTTP `Range`（`206 Partial Content`）实现按需分段加载与拖动定位。
- 交互式 HTML 预览不能依赖同源存储（`localStorage`）或直接请求本地 API。
