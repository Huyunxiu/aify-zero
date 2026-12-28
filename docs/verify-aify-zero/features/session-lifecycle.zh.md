# 会话生命周期

会话是人打开、发消息、删掉的那个单位。这一页讲侧栏那一行、一个回合之后的对话，以及删掉
的会话会留下什么。

## 子特性

- 新建会话打开一份草稿对话。服务端那一行要等第一次发送之后才出现。
- 第一个回合收尾，行标题来自这次运行。
- 删除会话会把行拿掉，页面回到空白态，刷新之后仍然是删掉的状态。
- 已删的会话在每个入口都被拒绝：事件流、改名、审批策略、新的待办项，以及运行护栏的继续
  运行操作。
- 服务端保留会话自己的项目绑定。客户端再发一次项目 id，不会把没挂项目的会话重新挂上。

## 人以什么路径到达（用户视角）

打开登录链接。侧栏顶部有 `New Session`。按它，在输入框里打字，按 `Send`。答案出现，侧栏
出现带模型给的标题的那一行。纯文字回答上方没有步骤链标题；跑过步骤的回合才有
`Worked for <时长>`。

右键那一行，选 `Delete`；会话还在运行时这一项是禁用的，等它离开 `Running`。处于
`Interrupted` 的行可以删除。确认框标题是 `Delete session`。框里的 `Delete` 把它删掉。

## 怎么驱动

自动走，现场用 `session-delete` 剧本：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario session-delete
# 第二个终端，等 `[verify] ready` 之后：
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
```

驱动脚本按这个顺序断言：现场里没有会话、一个回合收尾、会话行出现、删除框打开、
页面回到 `Start a session`、刷新之后行还在不在（要不在）、对已删的 id 调
`session/enqueueInboxItem` 返回 `404 SESSION_NOT_FOUND`、API 列表不再有这个 id。

驱动器自己签发登录链接，所以十分钟的票据限制不到它。它要一个干净的现场：失败的那趟会
留下它建的会话，所以下一趟之前先停掉现场，再起一个新的。

打开浏览器手工走：

- 输入框：`getByRole("textbox", { name: "What would you like to know?" })`。
- 发送：`getByRole("button", { name: "Send", exact: true })`。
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

- `session-delete` 剧本把第一个会话命名成 `Session one`、第二个叫 `Session two`。
  `session-order` 用同样两个标题；别的剧本回答不一样，按标题找行会失败。
- 新行的 `updated_at` 只到秒。同一秒建的两个会话按 id 排，不按创建顺序；要求刷新后
  保持创建顺序时，中间等 1100 毫秒。
- 行要等列表查询刷新才出现。等行，别只等一个收尾的回合。
- 运行护栏拦停后，行会停在 `Interrupted`；读取会话不会把它改成 `Idle`。继续运行可再跑一轮，
  也可以直接删除该行。
- 一个现场只够走一趟。失败的那趟会留下会话，驱动器随后会拒绝这个现场；停掉它，再起一个。
- 删掉页面当前显示的那个会话，页面也会让开；删别的行不会。
- 现场 API 核对要用 `.e2e/verify/current.json` 里的机器令牌；浏览器 cookie 不是 Bearer
  令牌。
