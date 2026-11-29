# 审批

审批这条路决定一次工具调用是跑、是问、还是被拒。这一页讲档位选择器、每种档位对一次真实
工具调用的效果，以及代码里备好的那张卡。

## 子特性

- 审批档位控件显示当前姿态：`Read-only`、`Edit` 或 `Full access`。菜单把三个列成单选项。
- `Edit` 直接落文件改动，不问。它是新会话的默认值。
- `Read-only` 拒绝写盘和命令。拒绝以一句话的形式回到模型，文件不变。
- `Full access` 对每个类都回答允许，问卷除外。
- 审批卡渲染 `Approve` 和 `Deny`，批准之后是 `Approved`。今天没有任何档位会对内置工具
  发问，所以人挑档位走不到这张卡。
- 档位属于会话：创建时复制一份，之后与 Bot 独立。

## 人以什么路径到达（用户视角）

打开一个会话。档位按钮在输入框工具栏里，显示当前文字（默认 `Edit`）。按它，从菜单里挑
一个姿态。

发一条会改文件的消息。`Edit` 下改动落地，右侧面板的 `Changes` 视图会列出来。切到
`Read-only`，再发同一条，调用被拒，出现
`This session's approval policy refuses writes to disk.`。文件不变。

## 怎么驱动

改文件这一趟在 `edit-then-answer` 现场跑：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

发 `Update the second line in notes.md`。用右上角的按钮打开右侧面板，选 `Changes`：它写着
`1 files changed`，树里有 `notes.md`。

换档位：`getByRole("button", { name: "Edit", exact: true })`，再点单选项
`getByRole("menuitemradio", { name: /^Read-only/u })`。再发同一条。对的样子：出现拒绝的那
句话，而 `.e2e/verify/current.json` 里 `projectDir` 下的 `notes.md` 仍然是 `second line`。

然后切 `Full access` 再发一次：改动落地，不出现任何卡。

同一条路写成无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/approval-policy.e2e.ts
```

## 坑

- 没有任何档位会对内置工具发问（ADR 0024）。等 `Approve` 的一趟会一直等下去；那张卡是
  留给「哪天又有档位会问」的表面。
- 选择器的项文字以姿态名开头，菜单里还有一个标题。要匹配 `menuitemradio`，不要匹配松散
  的文字。
- `Read-only` 用一句话拒绝，不出卡。自动化用例断言 `Approve` 不存在，正是这个原因。
- 没人启动的那种运行（定时器、日程）用会话存着的档位。档位回答的是「多久问一次」，不是
  「这次运行能不能发生」。
- 自动化用例里的定时器那条要真等满一分钟：定时器下限是契约，扫描循环还要再加一秒。
