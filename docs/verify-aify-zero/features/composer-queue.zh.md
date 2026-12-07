# 输入框与队列

输入框是人打字、挂附件、排队、停止的地方。这一页讲改动发送路径时会被弄坏的那些状态。

## 子特性

- 发一条消息。草稿为空（没有文字也没有附件）时，或会话没有模型时，`Send` 禁用。
- 用 `+` → `Add photos or files` 挂图片；隐藏输入框的名字是 `Upload files`。附件显示成缩略图，
  发送前 `Remove` 可以拿掉。
- 回合已提交或正在流式输出时，发送旁边出现 `Steer` | `Queue` 两个按钮。默认是
  `Steer`，除非这个浏览器把 `Queue` 存下来了；这个偏好是一个 `localStorage` 键，覆盖该
  浏览器里的每个会话。选 `Queue` 后发送按钮变成 `Send as queued message`。
- 待办浮层在输入框上方，用 `<n> pending` 作标题列出等着的东西。它提供 `Send now` 和
  `Remove`；有两条以上等待时出现 `Clear all`。
- `Stop` 结束这次回复。已经排队的项仍然排在队列里。
- 问卷可以顶替输入框。`Submit answers` 提交答案。

## 人以什么路径到达（用户视角）

打开任意会话。输入框在底部，占位文字是 `What would you like to know?`。打字，按 `Send`。

答案在流的时候，发送旁边会出现 `Steer` | `Queue`。选 `Queue`，再发两条。它们等在输入框
上方、标题为 `2 pending` 的浮层里。按 `Stop`，浮层里两条都还在。按 `Send now`，运行带着
排队的那段文字继续。

## 怎么驱动

这次运行要够长，才来得及往里打字，所以现场用 `slow-answer`：它的第一块内容等三秒。

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

手工路径：

- 输入框：`getByRole("textbox", { name: "What would you like to know?" })`。
- 发送：`getByRole("button", { name: "Send", exact: true })`。
- 队列模式：`getByRole("button", { name: "Queue", exact: true })`，然后
  `getByRole("button", { name: "Send as queued message" })`。
- 停止：`getByRole("button", { name: "Stop", exact: true })`。这个按钮只有
  `aria-label="Stop"`、没有文字，所以按文字找是找不到的。旁边还有 `Stop options`，
  松一点的名字会命中两个按钮。
- 附件：`getByLabel("Upload files")`，然后 `getByRole("button", { name: "Remove" })`。
- 浮层：`getByText("2 pending", { exact: true })`，再
  `getByRole("button", { name: "Send now" })`。
- 问卷：`getByRole("button", { name: "Submit answers" })`。

队列这一趟算对的样子：流的时候浮层里有两行 `Waiting`，标题是 `2 pending`；按 `Stop` 之后
待办还在，被停的回合带 `data-turn-status="aborted"`，只有在一个字都还没出来时才显示标题
`Stopped`；按 `Send now` 之后恰好一个回合收尾
（`data-turn-status="done"`），内容是 `Got both messages.`（纯文字回答上方没有步骤链标题）；
队列清空；对话里每条用户消息各出现一次。

同一条路写成无头用例，各自起现场：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/composer.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/batching.e2e.ts
```

## 坑

- `edit-then-answer` 不到一秒就跑完，队列控件根本不出现；用 `slow-answer`。
- `Steer` | `Queue` 这一对在回合已提交或正在流式输出时出现。先发第一条，等这一对出现，
  再去按 `Queue`。
- 队列模式会改发送按钮的名字。按名字匹配是不区分大小写的子串匹配，所以 `Send` 也会找到
  `Send as queued message` 和 `Send now`；在意模式时加 `exact: true`。
- 每次 Playwright 启动都是新浏览器，界面语言走 i18n 默认值 `en-US`。人签进去的浏览器
  可能是中文，那时来自 i18n 的选择器会失败：`Send`、`Queue`、`2 pending`、`Send now`、
  `Clear all`、`Waiting`。输入框的名字、`Upload files`、`Remove`、`Stop`、`Submit answers`
  是写死的英文，仍然能匹配。
