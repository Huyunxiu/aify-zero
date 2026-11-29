# 供应商与设置

设置里放着供应商、MCP 服务器和全局选择。这一页讲供应商列表、供应商下面的模型列表，以及
人到达它们的两条路。

## 子特性

- 全局设置分四节：`General`、`Appearance`、`Providers`、`MCP servers`。每节是
  `/settings/` 下的一个路由。
- 供应商：`Add provider` 打开对话框，有预设选择、`Protocol`、`API URL` 和 `API key`。
  供应商行可以编辑、删除、切启用。
- 模型：`Add models` 拉供应商的模型列表，加选中的，或者全加。模型带自己的输入种类；会话
  会拒绝模型不接受的输入种类。
- 密钥可以来自环境变量。那一行会写 `Key from environment: <名字>`，库里不存密钥。
- Bot 设置：Bot 的行菜单提供 `Configure`，里面有头像、MCP servers 和 Skills。

## 人以什么路径到达（用户视角）

按左下角的 `Settings`。设置侧栏显示四节，按 `Providers`。现场已经写好一条供应商，名字
`Fake`、一个模型 `fake-fast`，两个都是启用状态。

`Add provider` 打开对话框。挑一个预设，或者留在 `Custom`，填 `Name`、`API URL` 和
`API key`，然后 `Add`。`Add models` 填模型列表；留下要的，再按 `Add all` 或 `Add <n>`。

Bot 那条路从侧栏的 Bot 名字开始：打开它的行菜单，选 `Configure`。

## 怎么驱动

任何剧本都行，因为供应商对话框不需要模型：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

手工路径：

1. 打开登录链接，按 `Settings`，再按 `Providers`。
2. 对的样子：`Fake` 带 `fake-fast`，以及 `Add provider` 按钮。
3. 按 `Add provider`。`getByPlaceholder("e.g. OpenRouter")` 是供应商名，
   `getByPlaceholder("https://api.example.com/v1")` 是 API URL，
   `getByPlaceholder("e.g. sk-...")` 是密钥。
4. 按 `Add`。新行出现，名字就是你填的那个。
5. 在这行按 `Add models`；地址答得上的话，拉到的列表会出现。地址答不上是预期的失败路径，
   不是通过。
6. 用这行的菜单和 `Delete` 删掉这条测试供应商。对话框会提醒它的模型一起删。

一趟算对的样子：每个改动刷新之后都还在，而现场写好的 `fake-fast` 供应商和模型仍然在，
下一个会话还能发消息。

同一条路写成无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/settings-keepalive.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/bots-settings.e2e.ts
```

## 坑

- 删供应商会删掉它的模型。删完之后模型选择器里还列着，就是 bug。
- 密钥可以是一个环境变量名。行上写着 `Key from environment` 时，密钥不在库里；别指望
  对话框把它显示出来。
- Bot 的行菜单从头像打开，不是行文字：自动化用例右键
  `row.locator("span[aria-label]").first()`，再选 `Configure`。
- `Back to app` 回到会话。一趟设置在设置页收尾，会把应用留在下一趟不预期的状态。
- 现场拥有自己的数据目录。这里加的供应商在停场时消失；那是隔离，不是丢写。
