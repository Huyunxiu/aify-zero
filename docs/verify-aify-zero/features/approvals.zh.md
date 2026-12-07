# 审批

审批这条路决定一次工具调用是跑、是问、还是被拒。这一页讲档位选择器、每种档位对一次真实
工具调用的效果，以及代码里备好的那张卡。

## 子特性

- 审批档位控件显示当前姿态：`Read-only`、`Edit` 或 `Full access`。菜单把三个列成单选项。
- `Edit` 直接落文件改动，不问。它是新会话的默认值。
- `Read-only` 拒绝写盘和命令。拒绝以一句话的形式回到模型，文件不变。
- `Full access` 对每个类都回答允许，问卷除外。
- 审批卡渲染 `Approve` 和 `Deny`。一旦回答，卡片立刻离开页面，所以人不会看到已回答的状态。
  没有任何档位会在改动前发问；问卷是每个档位都会停下的唯一内置调用，它画自己的正文，
  不画这张卡。
- 档位属于会话：创建时复制一份，之后与 Bot 独立。

## 人以什么路径到达（用户视角）

先建一个项目：`New project`，填名字，路径指到 `.e2e/verify/current.json` 里的
`projectDir`。再在这个项目里开一个会话（悬停项目，按 `New session in this project`）。
没有项目，会话就没有工作目录，改动落不了地。

档位按钮在输入框工具栏里，显示当前文字（默认 `Edit`）。按它，从菜单里挑一个姿态。

发 `Update the second line in notes.md`。`Edit` 下改动落地，右侧面板的 `Changes` 视图会
列出来。`Read-only` 要用新的现场：假供应商每条规则只花一次，同一个现场里再发一条根本到
不了工具调用。

## 怎么驱动

一个档位要一个现场。假供应商每条规则只花一次，同一个现场里再发一条会撞上已经用完的
剧本：回合显示 `Working`，重试五次、退避约三十秒后才以错误结束；没有工具调用，也不会
出现拒绝的那句话。

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

打开现场，建好指向 `projectDir` 的项目，在项目里开会话，然后：

- 档位按钮：`getByRole("button", { name: "Edit", exact: true })`，再点单选项，例如
  `getByRole("menuitemradio", { name: /^Read-only/u })`。
- 发 `Update the second line in notes.md`。
- 右侧面板：右上角的按钮打开它，选 `Changes`。它写着 `1 files changed`，树里有
  `notes.md`。
- `Edit` 下，`projectDir` 里的 `notes.md` 是 `second line edited`。
- `Read-only` 下，出现拒绝的那句话，文件仍然是 `second line`。

换下一个档位：跑 `scene.ts stop`，起一个新现场，重新建项目。`Full access` 对这个工具和
`Edit` 一样放行，不出卡。

同一条路写成无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/approval-policy.e2e.ts
```

## 坑

- 没有任何档位会在改动前发问（ADR 0024）。问卷是例外：每个档位都在那里停下，它画自己的
  正文。等 `Approve` 的一趟会一直等下去；那张卡是留给将来某个层级重新发问的。
  留给「哪天又有档位会问」的表面。
- 选择器的项文字以姿态名开头，菜单里还有一个标题。要匹配 `menuitemradio`，不要匹配松散
  的文字。
- `Read-only` 用一句话拒绝，不出卡。自动化用例断言 `Approve` 不存在，正是这个原因。
- 同一个现场里再发一条到不了工具调用：假供应商的规则已经花完，回合重试五次、约三十秒后
  才以错误结束。每个档位重启一次现场。
- 没人启动的那种运行（定时器、日程）用会话存着的档位。档位回答的是「多久问一次」，不是
  「这次运行能不能发生」。
- 自动化用例里的定时器那条要真等满一分钟：定时器下限是契约，扫描循环还要再加一秒。
