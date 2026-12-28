# 供应商与设置

> 中文副本。以 [providers-settings.md](./providers-settings.md) 为准。

设置里放着供应商、MCP 服务器和全局选择。这一页讲供应商列表、供应商下面的模型列表，以及
人到达它们的两条路。

## 子特性

- 全局设置分五节：`General`、`Appearance`、`Memory`、`Shortcuts`、`Providers`。每节是
  `/settings/` 下的一个路由。MCP 服务器在能力中心下。
- `General` 有运行护栏预算字段与保存按钮。Bot 设置的 `模型与提示词` 有
  `覆盖全局设置` 与三个预算字段。
- 供应商：`Add provider` 打开一个对话框，里面有预设选择、`Protocol`、`API URL`、`API key`
  和模型区。按 `Fetch models` 在同一张对话框里拉供应商的模型列表；按钮一直可用，再按
  一次会刷新列表。供应商行点开就在原地编辑；启用和删除都在那个编辑器里。
- 模型：新建和编辑共用同一个选择器。新建在 `Fetch models` 后内联显示；编辑的 `Add models`
  用对话框打开。再次拉取后保留已选模型。搜索按模型 id 或显示名过滤，忽略大小写；没有 id
  或显示名精确匹配（忽略大小写）时，也可以直接填模型 id。模型带自己的输入种类；会话会
  拒绝模型不接受的输入种类。
- 密钥可以来自环境变量。编辑器会在 `API key` 下写 `Key from environment: <名字>`，库里
  不存密钥。
- Bot 设置：Bot 的行菜单提供 `Configure`。分区是「通用」「模型与提示词」「Skills」「委派」
  「MCP 服务器」「插件」「工具与运行环境」；「记忆」是独立链接。

## 人以什么路径到达（用户视角）

按左下角的 `Settings`。设置侧栏显示五节，按 `Providers`。现场已经写好一条供应商，行上
写着 `Fake` 和 `1 model`，两个都是启用状态。点开这一行才看得到 `fake-fast`。

`Add provider` 打开对话框。挑一个预设，或者留在 `Custom`，填 `Name`、`API URL` 和
`API key`，然后按 `Fetch models`。留下要的模型，再按 `Create provider (<n> models)`。
没有模型时，`Save without models` 先把连接存下来。编辑里，`Add models` 打开对话框并
拉列表；留下要的，再按 `Add <n>`。

Bot 那条路从侧栏的 Bot 名字开始：打开它的行菜单，选 `Configure`。

## 怎么驱动

任何剧本都行，供应商这一趟不需要模型，默认剧本就够：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

手工路径：

1. 打开登录链接，按 `Settings`，再按 `Providers`。
2. 对的样子：`Fake`、`1 model`，以及 `Add provider` 按钮。
3. 按 `Add provider`。`getByPlaceholder("e.g. OpenRouter")` 是供应商名，
   `getByPlaceholder("https://api.example.com/v1")` 是 API URL，
   `getByPlaceholder("e.g. sk-...")` 是密钥。
4. 按 `Save without models`。新行出现，名字是你填的，没有模型。
5. 点开这一行。按 `Add models`，对话框拉列表。勾 `fake-fast`，按 `Add 1`，再按 `Save`。
   行上写 `1 model`。
6. 在编辑器底部按 `Delete provider`，再按 `Delete`。没有模型时底部问
   `Delete this provider?`，有模型时问 `Delete it with <n> models?`。

主路径再建一个供应商：按 `Fetch models`，勾一个模型，按 `Create provider (1 model)`。
再按一次 `Fetch models` 会刷新列表，已选模型仍保持选中。如果 API 地址答不上，列表会显示
错误；在搜索框里填一个模型 id 就能继续。空列表会报错，但搜索框同样可以填模型 id。

添加对话框也接受手填模型 id。点弹窗外或按 Esc 关闭时，不会添加本次勾选的模型。

一趟算对的样子：每个改动刷新之后都还在，而现场写好的 `fake-fast` 供应商和模型仍然在，
下一个会话还能发消息。

同一条路写成无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/settings-keepalive.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/bots-settings.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/provider-settings.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/provider-models.e2e.ts
```

## 坑

- 删供应商会删掉它的模型。删完之后模型选择器里还列着，就是 bug。
- 密钥可以是一个环境变量名。编辑器写着 `Key from environment` 时，密钥不在库里；别指望
  它会显示出一个值。
- Bot 的行菜单在行内任意位置都能打开。自动化用例右键头像（`span[aria-label]`），再选
  `Configure`。
- `Back to app` 回到会话。一趟设置在设置页收尾，会把应用留在下一趟不预期的状态。
- 现场拥有自己的数据目录。这里加的供应商在停场时消失；那是隔离，不是丢写。
