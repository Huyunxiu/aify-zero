# Bot 委派

一个 Bot 决定它的会话可以启动哪些自定义 Bot 作为委派 Bot。这一页讲设置；运行另有页面。

## 子特性

- Delegation 段是独立地址：`/bots/<bot id>/settings/delegation`，从 Bot 行菜单
  （`Configure`）与设置列表里的 `Delegation` 进入。
- 控件是三选一：`None`、`All`、`Selected`。新 Bot 与升级前就存在的 Bot 一律从 `None`
  开始。
- 永远不提供这个 Bot 自己。名单由服务端给：活跃 Bot 减去它自己，所以没有可委派对象的
  Bot 显示 `No other Bots.`
- 点一下就写入，刷新后仍在。`Selected` 把勾选的 id 存在 `bot.delegation.botIds`。

## 人以什么路径到达（用户视角）

在侧栏对某个 Bot 用行菜单（或右键）选 `Configure`。设置对话框停在 `General`，再选
`Delegation`。

对的样子：新 Bot 的段上 `None` 处于按下状态。点 `All`，控件变成 `All` 按下，刷新后仍是
`All`。在只有一个 Bot 的场景里点 `Selected`，出现 `No other Bots.`。

## 用场景驱动

这个设置不需要模型，任何剧本都行；无头用例用 `slow-answer` 只是因为它要在运行中的会话
上打开对话框：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

选择器：

- 进入段：`getByRole("button", { name: "Delegation" })`。
- 当前模式：`getByRole("button", { name: "None", pressed: true })`（`All`、`Selected` 同理）。
- 空名单：`getByText("No other Bots.")`。

完整通过的样子：进来时 `None` 按下，点击后 `All` 按下，刷新后仍是 `All` 按下，`Selected`
下出现 `No other Bots.`。

同一条路径的无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/bot-delegation.e2e.ts
```

## 坑

- 设置是模态对话框，会盖住对话区。后面的运行照旧进行，但对话框开着时它的文字不在页面里；
  要断言「流没被停掉」，得读会话地址，而不是被盖住的对话区。
- 控件通过 `bot/update` 保存，保存期间是禁用的，所以它显示的是服务端的答复，不是乐观值。
  刷新之前先等请求结束，否则页面可能还拿着点击前读到的那一行。
- Bot 不能委派给自己，段里也没有一行专门说明。缺席本身就是事实：单 Bot 场景的名单是空的。
