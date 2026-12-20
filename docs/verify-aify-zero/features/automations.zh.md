# 自动化任务

一条自动化任务（Automation）属于某个 Bot，不属于某次聊天。运营者可以在 `/automations`
上手动建一条，也可以让聊天用工具建；每次触发都在一个**自动化会话**里跑，侧栏用它自己的
「自动化」分组收这些运行。这份文件覆盖页面、表单、触发和删除这四条路径。

## 子功能

- 「自动化」按钮在侧栏头部、`New Session` 的正下方，带一个徽标：先显示等待审批的数量，
  再显示未读运行。
- `/automations` 在主内容区打开。侧栏留着，页面不是设置那种全屏浮层；原先打开的会话仍
  挂载在后面。
- 页面是主内容区里的一张卡片，和会话、设置页用的是同一种「岛」（Island）卡片。页头留在
  原位，列表在卡片内滚动。
- 列表默认是表格视图，可在表格与网格之间切换；可按名称、提示词、Bot 和项目搜索，并有
  `Awaiting review` / `Paused` 筛选。表格行显示名称、计划、Bot、项目、运行数、下次运行、
  启用开关和行操作菜单（`Run now`、`Edit automation`、来源会话存在时的 `Created from`、
  `Delete automation`）；卡片显示名称、提示词、计划、Bot 和项目。表格视图里计划在 `md`
  以下隐藏，Bot 与运行数在 `sm` 以下隐藏，项目与下次运行在 `lg` 以下隐藏；暂停的行标
  `Paused`。筛选后为空显示 `No automations match these filters.` 并提供 `Clear filters`。
- 表单接受可选的名称、提示词、Bot、项目、模型与强度、审批策略、输出方式（「合并输出」/
  「隔离输出」）和规则（`daily` / `weekly` / `interval`）。模型、强度、策略留空时写的是
  「跟随 Bot 默认」。
- 「时区」那一行写明规则冻结的时区；设置为空时说明规则跟随本机时钟。日历规则会保留写入
  时用的那个时区。
- 「立即运行」立刻触发，不动计划时间。隔离输出下如果上一次运行还没结束，这次会被跳过，
  提示 `The previous run is still going, so this run was skipped.`。
- 第一次运行会长出侧栏文件夹：名称加右边缘的一个数字；有待审运行时数字换成待审标记。
  没有运行的自动化没有文件夹。运行行的标题是 `YYYY-MM-DD HH:mm · <摘要>`。
- 文件夹菜单只有一项「打开自动化任务」，点了在 `/automations` 上打开并标出那一行。
- 暂停保留配置的时间；重新启用会算下一次**严格将来**的触发，所以暂停不会补跑积压。
- 删除先确认，并说明会一起删掉几次运行；运行会话和普通会话走同一条删除会话生命周期
  （子树、记忆状态、收发件箱、定时器、后台任务、沙箱），接口返回
  `{ deleted, deletedSessionIds }`。只要名下还有运行中的会话（或忙碌的侧边会话），整个删除
  会在删任何会话前返回 `SESSION_BUSY`，自动化任务保留。最初创建它的那次聊天留着。

## 怎么走到这里（用户视角）

打开应用，点 `New Session` 下面的「自动化」。点「新建自动化」，填提示词、选模型、选规则，
按「创建」。列表里出现这一行，此时侧栏还没有文件夹。

在该行的 `Automation actions` 菜单里选 `Run now`。提示说自动化已开始运行，侧栏长出文件夹，
几秒后运行出现在里面。点那一行读通知块（`Automation fired`）和旁边的回答。用「自动化」按钮
或文件夹菜单的「打开自动化任务」回到列表。

## 用场景驱动

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario docs/verify-aify-zero/scenes/automations.json
# 看到 `[verify] ready` 之后，另开一个终端：
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature automations
```

场景应答一次标题生成和一次运行。驱动按顺序断言：场景里没有自动化、侧栏按钮打开
`/automations` 且 `New Session` 还在、空状态出现、表单用模型和 `interval` 规则建成一条、
下拉框显示的是人选的标签而不是线上值、时区那行没有印出原始设置、行到了接口、立即运行不动
`dueAt`、侧栏长出文件夹、运行以 `YYYY-MM-DD HH:mm · <摘要>` 落定、徽标把它算作未读、运行
显示通知块、深链接标出的只有那一行、删除后自动化与它的运行在接口上都读不到。

同一条路径的无头用例，跑在自己的栈上：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/automation.e2e.ts
```

## 坑

- Bot 没有默认模型、自动化也没写模型时会拒绝，错误码 `AUTOMATION_MODEL_REQUIRED`。这种
  Bot 必须在表单里写明模型；这是带文案的 400，不是内部错误。
- 一个场景只服务一次验证：假模型按顺序消费规则。每次驱动都起新场景，并先停掉旧的。
- 「立即运行」不动下次计划时间。如果 `dueAt` 变了，说明走的是流式那条路径，不是手动这条。
- 打开 `/automations` 不会盖住侧栏。如果侧栏消失，说明走了设置那种浮层路径。
- 等审批的运行让徽标停在审批计数上，它优先于未读计数。
- 名下还有运行中的会话时删除自动化任务会返回 `SESSION_BUSY`，什么都不改；等运行结束再删。
- 深链接点名的那一行带 `aria-current="true"`。断言那一行，不要只数数量：只有一条自动化时，
  数量什么也证明不了。
