# 交互式产物使用版本锁定的本地运行时资源与内置技能

> 中文副本。以 [`0071-interactive-artifacts-use-versioned-local-runtime-assets-and-builtin-skills.md`](./0071-interactive-artifacts-use-versioned-local-runtime-assets-and-builtin-skills.md) 为准。

交互式 HTML **Artifact** 运行在不透明源的 `<iframe sandbox="allow-scripts">` 中（ADR 0069），常需要
在没有工作区打包器的前提下使用 UI 原语（`@ui-sdk/web`）。如果让生成的 HTML 直接引用外部 CDN
（`https://ui-sdk.dev/...`），离线场景会失效，未锁定别名也会让历史 **Artifact Revision** 发生行为
漂移；而如果把编写指南塞进 `present-artifact` 工具描述，则每轮模型调用都会白白增加上下文占用。

API 服务端通过免认证、允许跨域（`Access-Control-Allow-Origin: *`）、不可变强缓存的公开静态路由
（`/api/artifact-assets/ui-sdk-web@<version>/web.js` 与 `web.css`），直接从编译期嵌入的静态产物中托管
锁定精确版本的 `@ui-sdk/web` JS 与 CSS。交互式 HTML 编写指南放在按需加载的**内置技能**
（`artifact-html`）中提供精确版本路径，并用单元测试锁定 `present-artifact` 工具序列化定义体积上限
为 3 KB。

## 考虑过的选项

- **直接引用外部 `ui-sdk.dev` CDN 脚本**：离线或受限网络环境下无法加载，上游浮动标签更新还会破坏
  历史快照。
- **在每份 HTML 快照中完整内联 `@ui-sdk/web` 代码**：每个 HTML **Artifact Revision** 都会重复携带
  数百 KB 运行时代码，并污染源码视图。
- **请求时从磁盘 `node_modules` 读取 `@ui-sdk/web`**：会破坏单文件服务端打包产物（`apps/server` 与
  桌面端打包后的 `server-entry.cjs`）。
- **把 HTML 编写指南放进 `present-artifact` 工具描述**：即便会话从未生成 HTML **Artifact**，每轮
  对话也都要支付额外 token。

## 后果

- 浏览器与桌面端中的交互式 HTML **Artifact** 均可完全离线运行，且行为严格锁定于对应版本的
  `@ui-sdk/web`。
- 若将单个 HTML 文件下载到本地并用 `file://` 直接打开，将无法解析服务端相对路径
  `/api/artifact-assets/...`（除非后续单独增加自包含导出模式）。
- **内置技能**覆盖优先级低于项目、Bot 与全局技能（`project > bot > global > builtin`），用户可用同名
  技能覆盖 `artifact-html`，同时即使 Bot 禁用宿主机全局技能时它仍保持可用。
