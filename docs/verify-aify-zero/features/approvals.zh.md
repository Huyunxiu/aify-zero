# 审批

> 中文副本。以 [`approvals.md`](./approvals.md) 为准。

审批这条路决定一次工具调用是跑、是问、还是被拒。这一页讲档位选择器、四个档位、卡片上的
四个动作、`auto` 下的**审批裁判**，以及人从卡片上授予的**放行规则**。

## 子特性

- 审批档位控件显示当前姿态：`Read-only`、`Edit`、`Auto` 或 `Full access`。菜单把四个列成
  单选项。`Edit` 是新会话的默认值。
- `Read-only` 拒绝写盘和命令。拒绝以一句话的形式回到模型，文件不变。
- `Edit` 直接放行工作区内的 `write-file` / `edit-file`。它在这些调用前先问：shell 命令
  （`bash`、`powershell`）、`delete-file`、工作区外或写进 `.git` 的写盘、`web-fetch`、
  Bot 或 Automation 的写操作，以及非只读的 MCP 工具。
  命中**放行规则**的调用直接通过，不再问。MCP 服务器设了 `autoApprove` 时，它的非只读
  工具也直接通过。
- `Auto` 直接放行同一条快速通道、宿主自动放行和命中的**放行规则**，其余调用交给
  **审批裁判**。裁判放行，或用一句话拒绝；那句话回到助理，让它换一个更安全的调用而不打扰人。
- 裁判一律 fail closed。单回合内连续拒绝 3 次或累计拒绝 6 次、超时（30 秒）、判词不可读、
  裁判报错，都会让回合停在 `wait_review`，卡片显示原因。裁判模型在 `Settings` 里设置；
  没有设置时用会话当前模型。
- `Full access` 对每个类都回答允许，问卷除外。它对 shell 命令也不弹卡片。
- 卡片提供四个动作：仅本次批准；在本会话始终放行这条精确命令或这个动作；在已绑定项目里
  始终放行同一项（会话没有项目时改用所属 Bot）；以及可附带指导说明的拒绝。拒绝时写的说明
  会送给助理。
- 会话放行规则随重启保留。子代理审批把规则写在父会话上。分叉与侧边会话在创建时拷贝一份，
  之后各自独立。
- 项目与 Bot 的放行规则不拷进会话；它们保持实时，每次运行都会加载。
- 会话里至少有一条规则时，策略按钮旁出现 `Allow Rules (N)` 控件。它列出规则，也能删除其中
  一条。
- 命令放行规则只认一条精确命令及其运行的绝对目录。换一个参数、换一个目录、或换另一个 shell
  工具都不匹配。针对 `bash` 或 `powershell` 的工具放行规则，是放行其作用域内的全部 shell；
  卡片永不提供它，只有规则 API 能加。
- 档位与会话放行规则属于会话。项目与 Bot 的放行规则留在各自的作用域。

## 人以什么路径到达（用户视角）

先建一个项目：`New project`，填名字，路径指到 `.e2e/verify/current.json` 里的
`projectDir`。再在这个项目里开一个会话（悬停项目，按 `New session in this project`）。
没有项目，会话就没有工作目录，改动落不了地。

档位按钮在输入框工具栏里，显示当前文字（默认 `Edit`）。按它，从菜单里挑一个姿态。

有调用发问时卡片出现。`Edit` 下 shell 命令会问。卡片写出命令与它运行的目录，并给四个动作。

## 怎么驱动

一个档位要一个现场。假供应商每条规则只花一次，同一个现场里再发一条会撞上已经用完的剧本：
回合显示 `Working`，重试五次、退避约三十秒后才以错误结束；没有工具调用，也不会出现拒绝的
那句话。

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

打开现场，建好指向 `projectDir` 的项目，在项目里开会话，然后：

- 档位按钮：`getByRole("button", { name: "Edit", exact: true })`，再点单选项，例如
  `getByRole("menuitemradio", { name: /^Read-only/u })`。菜单必须列出 `Read-only`、`Edit`、
  `Auto`、`Full access`。
- 发 `Update the second line in notes.md`。
- `Edit` 下改动落地、不弹卡片。右侧面板的 `Changes` 视图显示 `1 files changed`（先按右上角
  的 `Files` 按钮，再在新标签页里选 `Changes`），`projectDir` 里的 `notes.md` 是
  `second line edited`。
- `Read-only` 下出现拒绝的那句话，文件仍是 `second line`。

### shell 命令会问，卡片能授予规则

`edit-then-answer` 的剧本改文件，而工作区内改文件永远不问。shell 命令会问，所以这一段要用
跑命令的剧本：`job-notice` 现场会在后台跑 `sleep 5; echo done`。

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario job-notice
```

- 保持档位 `Edit`，建好项目与会话，发一句要求跑后台命令的话。
- 卡片出现，带 `Allow once`、`Always allow this command in this session`、
  `Always allow this command in this Project`（没有项目时是 `… in this Bot`），以及拒绝输入框
  `No, tell the agent what to do`。卡片写出命令与 `Runs in: <目录>`。
- 按本会话那个动作。卡片离开页面，策略按钮旁出现放行规则控件：可见的是那个数字，无障碍名字
  才是 `Allow Rules (1)`。
- 打开它。弹层里是一条规则：精确命令加目录，不是 `All bash` / `All powershell` 这类整体放行。
- 通过 API 读回这条会话：行里带
  `"allowRules":[{"kind":"command","tool":"bash","command":"sleep 5; echo done","cwd":"<projectDir>"}]`。

### 没有裁判规则时 `auto` 会 fail closed

共享剧本里没有审批裁判的规则，所以 `Auto` 下供应商给裁判的答复读不出来，回合就此停住。调用得
真到得了裁判：工作区内改文件走快速通道、永远不问，所以这一段要用 shell 命令。

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario job-notice
```

- 在第一条消息前选 `Auto`，再发一句要求跑后台命令的话。
- 卡片显示提示 `Auto approval judge unavailable: Approval Judge returned an unreadable
response.`，四个动作仍在，会话以 `wait_review` 结束。
- 想驱动放行或拒绝，给一份一次性剧本：规则的条件里含 `automated security Approval Judge`，
  答复是 `{"decision":"allow","reason":"<一句话>"}` 或 `{"decision":"deny",…}`。现场支持路径：
  `--scenario /tmp/<file>.json`。

同一路径的无头用例（只覆盖档位与文件写入）：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/approval-policy.e2e.ts
```

## 证据

一次 pass 需要两半，而且两半都必须能失败：

- 状态的截图（`03-policy-menu.png`、`10-approval-card.png`、`12-allow-rules-popover.png`、
  `14-auto-card.png`）；
- 副作用：磁盘上的 `notes.md`、`Changes` 视图，以及 API 为这条会话返回的 `allowRules` 数组。

菜单只有三项的档位截图是过期构建。卡片给了四个动作、而规则却显示 `All bash` 的，是错的规则。
`wait_review` 却不显示原因，是丢了理由。

## 坑

- 同一个现场里再发一条到不了工具：假供应商的规则用完了。回合重试五次、退避约三十秒后以错误
  结束。每个档位重开现场。
- `Read-only` 用一句话拒绝，不弹卡片。自动化套件正是为此断言「没有审批卡」。
- `Edit` 对 shell 命令会问，所以在 shell 调用后等「没有卡片」会一直等。改读卡片上的四个动作。
- 单选项的文字以档位名开头，菜单里还有一行标题。匹配 `menuitemradio`，不要匹配宽泛的文字。
- 没人启动的运行（定时器、排程）用存下来的档位。档位决定问得多勤，不决定运行能不能发生。
- 自动化套件里的定时器用例要等满一分钟：定时器最小值是契约，扫描循环再加一秒。
- 目前没有 Playwright 用例驱动卡片的四个动作、`Auto` 或 `Allow Rules` 控件。这些手工驱动，
  并把上面的证据写下来。
