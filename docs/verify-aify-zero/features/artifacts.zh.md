# 产物

> 中文副本。以 [`artifacts.md`](./artifacts.md) 为准。

产物是助手从会话工作区的文件里呈现出来的交付物。这一页讲产物列表、并列的产物详情标签、版本、图库和 HTML 预览。

## 子特性

- 助手呈现产物后，这一回合显示一条产物卡片栏。每张卡片有标题和 `v<n>` 徽标。点卡片会选中该
  产物：产物列表来到前面，对应行高亮。此时还不打开详情；再点高亮的那一行才打开产物详情标签。
- 产物列表是全宽列表。每一行显示类型和大小。点一行会在会话面板里打开一个并列的产物详情标签，
  产物标签仍留在那里。再次选中同一产物会复用它的标签。
- 新的 `present-artifact` 调用产生新版本后，正在查看的产物详情标签会跟随最新版本。未激活的标签
  等激活后再跟随。
- 固定旧版本后，标签名带 `v<n>`，内容是那个旧版本。点最新版本的卡片会取消固定。固定版本消失
  时，详情回退到最新版本并显示 toast。
- `Preview` 和 `Source` 是切换按钮。Markdown 的 `Source` 显示 `# Notes`，`Preview` 显示
  渲染后的文字。
- 对 HTML，`Preview` 在沙箱 iframe 里挂载预览；`Source` 用源码替换 iframe，`Preview` 再恢复。
  `HTML URL` 输入框显示 iframe 的 URL。按 Enter 加载输入的 URL，按 `Reload` 重新请求当前
  URL。
- 图库一次显示一张图。点 `Zoom in` 后按钮变成 `Reset zoom` 并显示 `125%`；方向键切换图片。
- Bot 产物页有 `Continue in new session`。新会话会列出这份产物的副本，且不打开详情标签。
  Fork 会继承产物卡片；点旧版本卡会选中 Fork 的副本，再点行后打开同一个固定的 `v1`。

## 人以什么路径到达（用户视角）

启动 `artifact-workbench` 现场，打开登录链接。新建一个项目，目录填 `.e2e/verify/current.json`
里的 `projectDir`。现场已在该目录写好 `notes.md`，内容是 `first line` 和 `second line`；
在该目录里再放任意两张 PNG：`gallery/one.png` 和 `gallery/two.png`。

按 `New session in this project`，发送 `Create the first artifact`。出现
`First artifact is ready.` 后，回答下方的产物卡片栏有 `E2E Gallery v1` 和 `E2E Report v1`。

点右上角的 `Files`，再选 `Artifacts`。产物标签列出 `E2E Report`（Markdown）和
`E2E Gallery`。此时没有打开详情。点 `E2E Report`：产物标签旁打开一个 `E2E Report` 产物详情
标签，显示报告文字。

发送 `Update the artifact`，等 `Second artifact is ready.`。正在查看的详情跟到 v2，显示改过
的文字。点 `Source`：看到 `# Notes`，`Source` 按钮的 `aria-pressed="true"`。点 `Preview`
恢复渲染后的文字。

点第一个回答里的 `E2E Report v1` 卡片。产物标签来到前面，`E2E Report` 那一行高亮；此时还
没有详情。点这一行：标签名带 `v1`，显示旧文字，没有这处改动。再点 `v2` 卡片和高亮的同一
行：版本后缀消失，改过的文字回来。

点 `Artifacts` 标签，再点 `E2E Gallery` 行。详情显示 `1 / 2`。点 `Zoom in`：按钮变成
`Reset zoom`，显示 `125%`。按方向键右，计数变成 `2 / 2`。

## 怎么驱动

启动 workbench 现场：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifact-workbench
```

它需要现场的 `projectDir` 里有 `gallery/one.png` 和 `gallery/two.png`。这个剧本先呈现图库，
再呈现 Markdown 报告；第二轮修改 `notes.md`，再呈现报告 v2。

一个现场用完一套规则后就不能再用。另一趟验收要停掉它，再起一个新现场。

HTML 预览另起一个新现场：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifact-v2-html
```

等 `[verify] ready` 后，在 `projectDir` 里加入 `site/index.html` 和
`site/styles/theme.css`。`e2e/artifact-workbench.e2e.ts` 第二个用例里的夹具会加载本地
`@ui-sdk/web` 脚本和样式，渲染 `ui-tabs` 元素，并把页面背景设为 `rgb(15, 23, 42)`。v2
会把背景改成 `rgb(20, 83, 45)`。

为现场新建项目，在项目里开会话，发送 `Create interactive html`。出现
`Interactive v1 is ready.` 后，点 `Files`，选 `Artifacts`，再选 `E2E Interactive HTML`。

- 沙箱 iframe 显示 `Overview panel body`。点 iframe 里的 `Details` 标签：显示
  `Details panel body`。
- `HTML URL` 输入框的值就是 iframe 的 `src`。在 URL 后追加 `?via=address`，按 Enter，确认
  iframe 的 `src` 和输入框都是这个新 URL。
- 点 `Reload`。iframe 再请求同一个 URL，页面仍可见。
- 点 `Source`：`Source` 的 `aria-pressed="true"`，iframe 消失，看到 HTML 文本。点
  `Preview`：iframe 回来，`Preview` 的 `aria-pressed="true"`。
- 发送 `Tweak theme css`。出现 `Interactive v2 is ready.` 后，iframe 的 URL 不再带
  `?via=address`，输入框跟到新的 `src`，页面背景是 `rgb(20, 83, 45)`。
- 在新浏览器标签里打开当前 iframe URL。页面渲染同样的内容；`window.origin` 是 `"null"`，
  访问 `localStorage` 会抛 `SecurityError`。

同一条路写成无头用例，各用自己的栈：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/artifact-workbench.e2e.ts
```

常用选择器：

- 产物标签面板：`getByRole("tabpanel", { name: /Artifacts/u })`。
- 列表行：`[data-part="artifact-list"] button`。
- 详情：`[data-part="artifact-detail"]`。
- 产物卡片栏：`[data-part="artifact-strip"]`。
- HTML iframe：`[data-part="artifact-html-frame"]`。
- HTML URL：`getByRole("textbox", { name: "HTML URL" })`。

## 容易踩的点

- 点产物卡片栏里的卡片不会打开详情。它只选中并高亮列表行。点那一行才打开产物详情标签。
- workbench 剧本修改 `notes.md` 里的 `second line`。文件改过以后，这条修改规则就匹配不上了。
  换一个新现场，或在更新前把初始文字恢复。
- 图库标题会同时匹配列表行和详情标签。列表选择器限定在 `[data-part="artifact-list"]` 里，
  详情标签用 `tab` 角色来查。
- 整页刷新会把会话面板重置回初始的 `New tab`。产物和版本仍在数据库里；用
  `Files` → `Artifacts` 重新打开再继续。
- 当前的 `ARTIFACT_UI_FEATURES` 值会隐藏 `Archive`、`Restore to workspace`、独立页面入口和
  版本胶囊。固定版本只能在详情标签名的 `v<n>` 后缀上看到。某个开关改为 true 时，要在同一个
  改动里更新本指南和 `e2e/artifact-workbench.e2e.ts`。
- HTML 夹具必须使用现场里的本地 `@ui-sdk/web` URL。资源缺失时 `ui-tabs` 不会升级，面板文字
  也不会出现。
- HTML 预览按设计具有不透明沙箱来源。`localStorage` 抛 `SecurityError` 证明沙箱生效，不要把它
  报成产品缺陷。
