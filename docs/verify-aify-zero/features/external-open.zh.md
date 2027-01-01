# 外部打开

> 中文副本。以 [`external-open.md`](./external-open.md) 为准。

外部打开用已安装的操作系统应用打开本地工作区文件、工作区目录或已落盘的**产出文件**，
或者在系统文件管理器中显示它。它和应用内的**查看器注册表**（`Open with` 插件查看器
切换）彼此独立。

## 子特性

- **拆分按钮**：文件视图标题栏、改动视图标题栏、产出详情工具栏
  （`DeliverableExportControls`）、产出页面和 FileCardPreview。左侧主按钮显示记住的或
  默认的 App 图标，一次点击即打开。下拉菜单列出约六个主 App、溢出项的**其他 App**子菜单，
  底部是**在访达中显示** / **在文件夹中显示**。
- **标题栏智能目标**：文件视图和改动视图在选中文件时指向该文件，否则指向工作区根目录。
- **文件树右键菜单**：在文件视图或改动视图中右键文件或目录节点，用匹配的 App 打开该节点
  或在文件管理器中显示它。菜单在靠近边缘打开、异步发现后变高或展开其他 App 时仍留在视口
  内；打开时聚焦第一个菜单项，ArrowDown、ArrowUp、Home、End 和 Escape 可用。
- **发现**：按描述符（`kind`、`filename`、可选 `mediaType`）查询，不要求先落盘路径。
  macOS 上由 LaunchServices（`NSWorkspace` + `UTType`）返回匹配类型的 App；
  `.ts`/`.tsx`/`.mts`/`.cts` 与无扩展名的 `Dockerfile`/`Makefile`/`.env` 走文本/源码 UTI，
  不会误判为 MPEG-2 视频。App 按 bundle ID 去重，优先 `/Applications` 与
  `/System/Applications`，并显示各自不同的 32 px `NSWorkspace` 图标
  （Electron `app.getFileIcon` 作为回退）。Windows 和 Linux 在同一适配器接缝下返回系统默认
  操作与在文件夹中显示。
- **偏好**：上次选择的 App 存在 `localStorage` 的 `external-open-app-prefs`，按扩展名
  （`ext:.ts`、`ext:.md` 等）、无扩展名文本共用的 `text` 键和目录专用的 `directory` 键
  区分，刷新后仍保留。
- **产出落盘**：外部打开只在用户点击打开或显示时通过 `deliverable.prepareLocalOpen` 延迟
  解析产出路径，绝不把 `localEntryPaths`（无扩展名的 SHA-256 对象路径）交给系统。
- **防护**：没有桌面桥接的 Web 和连接到非回环服务器的桌面端隐藏外部打开界面。每个外部
  打开 IPC 都检查 `assertTrustedFrame`（主帧和受信任文档；拒绝 `aify-sandbox://` 和子帧），
  只接受主进程发现时登记的 appId，启动使用 `execFile` 参数数组和 `--`，拒绝直接执行可执行
  文件与安装包（只允许显式非终端 App 或显示位置），失败通过 `toast.error` 提示而不静默
  复制路径到剪贴板。

## 人以什么路径到达（用户视角）

在连接到回环服务器的桌面外壳中打开应用，创建项目和会话，在会话面板打开 `Files`。拆分
按钮在文件视图标题栏。在树中选中文件可切换目标；右键文件或目录打开上下文菜单。切到
`Changes` 可在改动视图使用相同控件。打开 `Outputs` 并选择产出，可看到工具栏拆分按钮。
从下拉菜单选择另一个 App 会更新记住的 App；点击**在访达中显示**可显示目标。

## 怎么驱动

可重复的浏览器证明会注入确定的桌面桥接并自己启动现场：

```bash
vp run e2e e2e/external-open.e2e.ts
```

它覆盖文件视图与改动视图拆分按钮、标题栏智能目标、按扩展名偏好跨刷新持久化、受限
`.dmg` 下拉、树右键菜单（视口内、键盘、显示位置、底部边缘冷启动异步发现），以及产出
延迟落盘（`prepareLocalOpen`）。

真实 macOS 桌面外壳使用共享的桌面现场辅助脚本。`--smoke` 检查受信任文档、桥接方法和一个
目录发现后停止：

```bash
vp exec tsx docs/verify-aify-zero/scripts/desktop-scene.ts --scenario edit-then-answer --smoke
```

不带 `--smoke` 时辅助脚本保持现场直到 SIGINT 或 SIGTERM。它会打印 `runDir`（工作区是
`runDir/project`）和证据目录。在真实 Electron 窗口中检查 LaunchServices 列表、不同 App
图标、真实启动和在访达中显示。导出的辅助 API 与注意事项见
[桌面端验收](../../development/desktop-acceptance.zh.md)。

稳定选择器：

- 拆分按钮根：`[data-part="external-open-button"]`；下拉触发按钮 `Choose app to open`；
  主按钮可访问名 `Open with <app>` 或 `Show in Finder`。
- 菜单：`[data-part="menu"]`；文件树右键菜单根还带 `data-file-tree-context-menu-root="true"`。
- 产出详情：`[data-part="deliverable-detail"]`；树节点：`role="treeitem"`。
- 偏好：`localStorage["external-open-app-prefs"]`。

## 注意事项

- Electron preload 中的 `window.aifyDesktop` 已冻结。用 `desktop-scene.ts` 的主进程
  inspector 观察 `shell.showItemInFolder`；不要在渲染端重定义桥接方法。
- 文件树右键菜单 portal 到 `document.body`。`@pierre/trees` 的 shadow DOM 内树键盘处理器
  会拦截 Arrow/Home/End，且 React 包装层不会在打开时聚焦菜单，所以菜单自己管理原生键盘
  监听与首次聚焦。
- 发现是异步的。App 列表或其他 App 子菜单变高时，菜单会重新测量并夹紧；不能只在打开时
  夹紧。
- macOS 上 `.ts` 默认被识别为 MPEG-2 传输流，没有语义 UTI 归一化就会出错。分类器先保留
  源码/文本 UTI 候选，再走扩展名查询。
- 产出必须走 `deliverable.prepareLocalOpen`。`localEntryPaths` 指向无扩展名的 SHA-256
  blob，不是用户文件路径。
- 验收运行的是 `electron-forge start` 开发模式，不是打包/公证后的 `.app`。未覆盖
  Windows/Linux 真机行为，只有回退适配器的单测。
- 已有的无关现象：Electron attach 模式下 `/api/workspace/file` 预览可能返回 401；远程连接
  的会话可能显示 “The requested chat was not found”，但防护仍会隐藏控件并拒绝 IPC。
