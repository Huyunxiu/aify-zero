---
name: artifacts
description: 使用离线 react-v1 和 @ui-sdk/web 构建交互式产物（Artifact），支持 aify-view 内嵌、主题继承和按需持久化存储。
---

# 交互式产物（`@aify/artifacts`）

使用 `@aify/artifacts`（`present_artifact`）构建交互式创意应用、仪表盘、计算器、追踪器以及 2D/3D 可视化。

## 与内核产出文件（`present-deliverable`）的边界

- 静态文件与文件包使用 `present-deliverable`（CSV/TSV、PDF、图片、音频、视频、代码文件、Office 文档或只读静态 HTML 报告）。
- 交互式 React 或 HTML 应用使用 `present_artifact`。

## 格式

- `react`（`react-v1`）：单文件 `.tsx`/`.jsx`（或多文件包），默认导出组件，由离线 `sucrase` 转译并使用本地 `@tailwindcss/browser` 渲染样式。
- `html`（`ui-sdk-web@0.1.0-beta.25`）：使用本地托管的 `@ui-sdk/web` 组件构建交互式 HTML（稳定别名 `/api/plugin-sandbox/builtin-assets/@aify/artifacts/ui-sdk-web/web.js` 与 `web.css`，或带版本号路径 `/api/plugin-sandbox/builtin-assets/@aify/artifacts/ui-sdk-web@0.1.0-beta.25/web.js`）。

## 内嵌展示（`aify-view`）

调用 `present_artifact` 后，在正文段落之间使用普通的 `aify-view` 代码围栏填入返回的视图句柄：

````markdown
```aify-view
v-1234abcd
```
````

## 离线 `react-v1` 库（`importmap`）

离线环境仅提供以下预打包库：

- `react`
- `react-dom`
- `@ui-sdk/react`（按子路径导入，如 `@ui-sdk/react/tabs`、`@ui-sdk/react/dialog`）
- `lucide-react`
- `recharts`
- `d3`
- `three`
- `papaparse`

## 主题变量与自定义设计

生成的产物默认继承宿主的亮/暗模式与 `--aify-*` Theme Tokens（`bg-background`、`text-foreground`、`bg-card`、`text-primary`、`bg-muted`、`border-border`）。自定义样式或显式 `DESIGN.md` 规范可以覆盖默认值。

## 按需持久化存储（`storage`）

当产物需要在刷新和版本更新（`v1` -> `v2`）间保留用户数据时，传入 `capabilities: ["storage"]` 并使用 `window.aify.storage`：

- `await window.aify.storage.get(key)`
- `await window.aify.storage.set(key, jsonValue)`
- `await window.aify.storage.delete(key)`
- `await window.aify.storage.list(prefix?)`

配额：规范化相对键（`<= 256` 字符，禁止 `..`）、仅限合法 JSON、单条 `<= 256 KB`、单个产物最多 `200` 条、总计 `<= 4 MB`。

## 增量修订

迭代时复用同一个 `key`。传入 `carryFromPrevious: true` 与变更的 `files`（或 `code`）、可选的 `removePaths`，以及用于乐观并发控制的 `baseRevision`。传入 `carryFromPrevious: true` 且省略 `capabilities` 时，自动继承上一版本的权限。
