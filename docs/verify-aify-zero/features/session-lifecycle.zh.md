# 会话生命周期

会话是人打开、发消息、删掉的那个单位。这一页讲侧栏那一行、一个回合之后的对话，以及删掉
的会话会留下什么。

## 子特性

- 新建会话会建一行，并打开它的对话。
- 第一个回合收尾，行标题来自这次运行。
- 删除会话会把行拿掉，页面回到空白态，刷新之后仍然是删掉的状态。
- 已删的会话在每个入口都被拒绝：事件流、改名、审批策略、新的待办项。
- 服务端保留会话自己的项目绑定。客户端再发一次项目 id，不会把没挂项目的会话重新挂上。

## 人以什么路径到达（用户视角）

打开登录链接。侧栏顶部有 `New Session`。按它，在输入框里打字，按 `Send`。回合以答案上方
的 `Finished` 收尾，侧栏出现带模型给的标题的那一行。

右键那一行，选 `Delete`。确认框写着是哪个会话。框里的 `Delete` 把它删掉。

## 怎么驱动

自动走，现场用 `session-delete` 剧本：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario session-delete
# 第二个终端，等 `[verify] ready` 之后：
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
```

驱动脚本按这个顺序断言：会话行出现、一个回合收尾、删除框点名该会话、页面回到
`Start a session`、刷新之后行还在不在（要不在）、API 列表不再有这个 id、
`session/enqueueInboxItem` 返回 `404 SESSION_NOT_FOUND`。

打开浏览器手工走：

- 输入框：`getByRole("textbox", { name: "What would you like to know?" })`。
- 发送：`getByRole("button", { name: "Send" })`。
- 会话行：`getByRole("button", { name: /<标题>/ })`。同一个标题也在对话头部，所以
  `getByText(标题)` 先命中头部，右键就落在一个没有菜单的元素上。
- 右键菜单：`getByRole("menuitem", { name: "Delete" })`。
- 确认：`getByText("Delete session", { exact: true })`，再
  `getByRole("button", { name: "Delete", exact: true })`。
- 空白态：`getByText("Start a session", { exact: true })`。

同一条路写成无头用例，自己起现场：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/session-delete.e2e.ts
```

## 坑

- `session-delete` 剧本把第一个会话命名成 `Session one`、第二个叫 `Session two`。别的
  剧本回答不一样，按标题找行会失败。
- `updated_at` 只有一秒精度。同一秒建的两个会话，列表顺序不稳；要求刷新后保持顺序时，
  中间等 1100 毫秒。
- 行要等列表查询刷新才出现。等行，别只等 `Finished`。
- 删掉页面当前显示的那个会话，页面也会让开；删别的行不会。
- 现场 API 核对要用 `.e2e/verify/current.json` 里的机器令牌；浏览器 cookie 不是 Bearer
  令牌。
