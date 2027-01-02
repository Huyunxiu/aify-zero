# 端到端测试

> 中文副本。以 [`e2e.md`](./e2e.md) 为准。

要验「整套东西还串得起来」时看这一页。每个用例一套现场：一个浏览器、一个真实的 API 进程，跑完就拆。

它管的是接缝，不是逻辑：

| 接缝                    | 用例怎么碰到它                                                         |
| ----------------------- | ---------------------------------------------------------------------- |
| 浏览器 ↔ 本机 API       | 用 server 打印的登录链接换 cookie，页面自己发请求                      |
| HTTP ↔ 运行器           | 发一句话，等运行器把这个回合跑完                                       |
| 运行器 ↔ 沙箱           | 模型要一次 `edit-file`，工具真的落在磁盘上                             |
| 磁盘 ↔ 改动视图         | 会话面板用基线比较，列出被改的那个文件                                 |
| 任务注册表 ↔ 收件箱     | 后台命令结算后投一条完成通知，空闲会话因此被唤醒                       |
| 定时器 ↔ 收件箱         | 定时器到点后投一条待办项，空闲会话因此被唤醒                           |
| 自动化 ↔ 页面与侧栏     | 页面手动建一条、`立即运行`起一次运行，侧栏长出文件夹，运行能当会话打开 |
| 通知 ↔ 会话记录         | 那条回合出现在会话里，形状是通知块而不是用户气泡                       |
| 发件箱 ↔ 应用通道       | 订阅那条通道，运行落定后收到通知，回执后状态归零                       |
| 审批策略 ↔ 运行器与界面 | 会话存的策略装进运行，卡片出不出由它决定                               |

模型侧由[假供应商](fake-provider.md)应答。它替的是供应商，所以这些用例不联网、不花钱、结果确定。

## 跑

```bash
vp run e2e
```

Storybook 冒烟测试有自己的命令，因为它们会启动 Storybook：

```bash
vp run e2e:storybook
```

它在 CI 中接在其余端到端用例之后运行。`vp run e2e` 不运行它。
它检查桌面端更新状态、筛选栏交互，以及每个带 `play` 函数的故事。出现控制台或页面
错误时，测试失败。

第一次要装浏览器。macOS 和 Windows 的浏览器自带依赖库；Linux 的库是单独的包，
装它们要 root：

| 系统    | 安装命令                                          |
| ------- | ------------------------------------------------- |
| macOS   | `vp exec playwright install chromium`             |
| Windows | `vp exec playwright install chromium`             |
| Linux   | `vp exec playwright install --with-deps chromium` |

Linux 上没有 root 时，把浏览器装进仓库，库解到它旁边。`apt-get` 与 `dpkg-deb` 是
Debian 的工具，别的发行版用各自的包管理器：

```bash
PLAYWRIGHT_BROWSERS_PATH=$PWD/.e2e/browsers vp exec playwright install chromium
apt-get download <package>            # 每个包一次
dpkg-deb -x <package>.deb .e2e/sysroot
```

`vp exec playwright install-deps --dry-run` 会列出包清单。e2e 配置和验证脚本会在当前
checkout、再到 worktree 的主 checkout 自动查找 `.e2e/browsers`，Linux 上还会查找
`.e2e/sysroot/usr/lib/x86_64-linux-gnu`。直接跑 `vp run e2e`，不用额外设环境变量。

两个目录都在 `.e2e/` 下，都不会进版本库。

热的一次约 15 秒，其中大半是 Vite 冷启动。

### 中文要字体

macOS 和 Windows 自带中文字体和彩色 emoji 字体。Linux 可能两样都没有：精简的镜像常常只有
DejaVu，而 DejaVu 没有汉字。那里每个汉字都画成一个空心方块，中文界面的截图因此什么都证明不了。

Linux 上没有 root 时，把字体放进用户字体目录。fontconfig 默认读 `~/.local/share/fonts`。
`apt-get` 与 `dpkg-deb` 是 Debian 的工具，别的发行版用各自的包管理器：

```bash
apt-get download fonts-noto-cjk fonts-noto-color-emoji
dpkg-deb -x fonts-noto-cjk_*.deb /tmp/cjk
cp /tmp/cjk/usr/share/fonts/opentype/noto/*.ttc ~/.local/share/fonts/noto-cjk/
dpkg-deb -x fonts-noto-color-emoji_*.deb /tmp/emoji
cp /tmp/emoji/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf ~/.local/share/fonts/noto-emoji/
```

浏览器启动时自己扫这个目录，镜像里没有 `fc-cache` 也不用装。

界面要的是 `"Geist Variable", sans-serif`。Geist 跟着工作区当 webfont 来，西文和空格都由
它出；汉字和 emoji 落到 `sans-serif`，由 fontconfig 选装好的那一个。

Linux 把 DejaVu 排在彩色 emoji 字体前面，而 DejaVu 里有几个单色的 emoji 字形。用一条用户
规则把彩色字体绑到 `sans-serif` 的最前面：

```xml
<!-- ~/.config/fontconfig/conf.d/70-noto-color-emoji.conf -->
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <alias binding="same">
    <family>sans-serif</family>
    <prefer><family>Noto Color Emoji</family></prefer>
  </alias>
</fontconfig>
```

这样之后，不加载 webfont 的页面会拿 emoji 字体的空格，比正常空格宽；界面本身加载 Geist，
所以文字不会变。

### 跑一条

把**文件路径**直接写在任务名后面，就只跑这个文件：

```bash
vp run e2e e2e/outbox.e2e.ts
```

传名字（`outbox`）不报错，但整套会全部跑一遍。不要把 `--` 放在任务名和路径之间：
Playwright 会把 `--` 后面的参数从过滤条件里去掉，所以 `vp run e2e -- e2e/outbox.e2e.ts`
也会跑整套。长写法是：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/outbox.e2e.ts
```

两种写法在已构建 Worker 包时都能用。`vp run e2e` 会在 Playwright 启动前构建它。长写法不会
执行这次构建，所以在干净检出上先运行 `vp run @workspace/worker#build`。

UI 改动必须先跑通对应界面的用例，再进入 Audit 门禁。下面的「按界面找用例」表是起点，门禁规则见
[docs/agents/verification.md](../agents/verification.md)。

### 临时探针

一次性的脚本可以直接 import `e2e/harness.ts` 起现场，不必写成 spec 文件。写法要用
`async function main()` 加 `void main()`：`vp exec tsx` 编译成 CommonJS，不接受顶层
`await`。

```bash
PLAYWRIGHT_BROWSERS_PATH=$PWD/.e2e/browsers \
LD_LIBRARY_PATH=$PWD/.e2e/sysroot/usr/lib/x86_64-linux-gnu \
vp exec tsx /tmp/probe.ts
```

探针脚本写验收证据时，叙述字段必须由本次捕获的观测计算，不能使用写作时固定的字符串。
每次运行写入新目录，或在清空输出目录前归档旧证据。报告要记录所检查的提交。

### 浏览器装在别处

e2e 配置和验证脚本会调用 `configurePlaywrightEnv()`。当前 checkout 有 `.e2e/browsers` 时用它，
否则在 worktree 的主 checkout 里找。Linux 上还有 `.e2e/sysroot/usr/lib/x86_64-linux-gnu` 时，
脚本会把它加进 `LD_LIBRARY_PATH`。显式设置的 `PLAYWRIGHT_BROWSERS_PATH` 与
`LD_LIBRARY_PATH` 优先；按你的 shell 语法设置（例如 PowerShell 里的
`$env:PLAYWRIGHT_BROWSERS_PATH = "..."`）。

每个操作系统都要装自己的 Chromium，不要把某个系统的浏览器文件复制到另一个系统。worktree 里，
查找先看 worktree，再看主 checkout，所以装在主 checkout 的浏览器在 worktree 删掉后仍可用。

浏览器的 locale 固定成 `en-US`；应用自己的语言走 i18n 默认值——每个用例都是新的
context，`localStorage` 是空的。

### CI 分片与 worker

完整的 Chromium 套件会在四个并行 job 中运行。每个 `End to end` job 是一个**分片**：
GitHub Actions 启动一台独立的 runner，Playwright 通过 `--shard=n/4` 只运行该分片负责的
用例。runner 内部的 Playwright **worker** 是同一台机器上的测试进程。CI 每个分片只保留
一个 worker，因为每条用例都会启动自己的 Vite dev server、API 进程和浏览器；每个分片开
两个 worker 时，首次页面加载会超时。本地运行也使用一个 worker。

每条用例仍在唯一的 `.e2e/runs/` 目录下启动自己的现场，所以分片和 worker 不共享数据库、
端口或浏览器 profile。各 job 在安装 Chromium 前恢复 `~/.cache/ms-playwright`；缓存命中时
跳过浏览器下载，系统依赖仍通过 `--with-deps` 安装。

## 按界面找用例

改动下面某个界面时，可以先跑这些用例：

| 界面                                                        | 用例                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 登录入口（已存令牌被拒时兑换票据）                          | `sign-in-gate.e2e.ts`                                                                |
| 会话面板的折叠与布局                                        | `session-panel-collapse.e2e.ts`                                                      |
| 会话面板里的 Trace View                                     | `trace-view.e2e.ts`                                                                  |
| 侧边会话（打开、刷新、重定向、转正）                        | `side-session.e2e.ts`                                                                |
| 委派 Bot 运行（Activity 视图点名 Bot）                      | `delegation-run.e2e.ts`                                                              |
| 子代理视图与审批                                            | `subagent-view.e2e.ts`、`subagent-approval.e2e.ts`                                   |
| 产出文件与交互式产物                                        | `artifacts-and-deliverables.e2e.ts`                                                  |
| 第二轮产物：图钉批注、上下文、AI 授权、离线导出、文件查看器 | `artifacts-wave2.e2e.ts`                                                             |
| 外部打开（文件视图、改动视图、产出、文件树右键菜单）        | `external-open.e2e.ts`                                                               |
| 会话列表与侧栏                                              | `sidebar-collapse.e2e.ts`、`session-order.e2e.ts`                                    |
| 运行护栏预算、继续运行与子代理拦停                          | `run-guard.e2e.ts`                                                                   |
| Background Dock 运行进度条（短/长运行与模型路径）           | `run-progress.e2e.ts`                                                                |
| 发件箱通知与隐藏页面的已读标记                              | `outbox.e2e.ts`、`outbox-hidden.e2e.ts`                                              |
| 透明效果和本地背景图片                                      | `transparency.e2e.ts`                                                                |
| Bot 删除（设置页、侧栏、隐藏会话）                          | `bot-delete.e2e.ts`                                                                  |
| Bot 与设置页地址                                            | `bots-settings.e2e.ts`、`settings-focus.e2e.ts`、`settings-keepalive.e2e.ts`         |
| 远端电脑 Worker 与电脑管理页                                | `remote-computer-worker.e2e.ts`                                                      |
| 网络接入与配对电脑端点切换                                  | `network-access-pairing.e2e.ts`                                                      |
| 自动化概览与列表                                            | `automation.e2e.ts`                                                                  |
| 插件详情与插件页面                                          | `plugin-capabilities.e2e.ts`、`plugin-canvas.e2e.ts`、`plugin-canvas-session.e2e.ts` |
| 主流程（项目、会话、消息、改动）                            | `journey.e2e.ts`                                                                     |
| 输入框模型选择器                                            | `model-select.e2e.ts`                                                                |
| Bot 头像                                                    | `bots-avatar.e2e.ts`                                                                 |
| 会话面板上下文拆分                                          | `context-breakdown.e2e.ts`                                                           |
| 后台任务完成通知                                            | `job-notice.e2e.ts`                                                                  |
| 定时器与收件箱                                              | `timer.e2e.ts`                                                                       |
| Storybook 桌面更新与过滤栏                                  | `storybook-desktop-update.e2e.ts`、`storybook-filter-bar.e2e.ts`                     |
| 带 `play` 函数的 Storybook 故事                             | `storybook-play-stories.e2e.ts`                                                      |

## 用例做什么

### 外部打开（`external-open.e2e.ts`）

两条用例在页面脚本运行前注入确定的 macOS 桌面桥接。

1. 文件视图与改动视图使用拆分按钮和树右键菜单。标题栏先指向工作区根目录，再指向选中的
   文件；选择 App 后按扩展名持久化并在刷新后保留；安装包显示受限下拉而不崩溃；靠近底部
   边缘异步发现后菜单仍留在视口内，ArrowDown/Home/End 移动键盘焦点，Escape 把焦点还给
   树节点，并能显示精确路径。改动视图对改动文件重复同样的菜单检查。
2. 产出延迟落盘：点击前 `prepareLocalOpen` 请求为 0，点击时为 1，打开路径以
   `/artifacts/open/<revision>/` 下的具名文件结尾。

### 主流程（`journey.e2e.ts`）

1. 用 `/?token=…` 打开，侧栏先显示 Bot；切到「项目」，项目组显示 `No projects`
2. 新建项目，主目录指向一个临时的 Git 仓库
3. 悬停项目行，在项目里新建会话
4. 输入一句话并发送
5. 用户消息出现在会话里
6. 工具步骤出现（`Edit` 开头的那一行）
7. 回合标题变成 `Finished`，回答文字在下面
8. 点右上角的入口展开右侧的会话面板，选「改动」
9. 改动视图说 `1 files changed`，树里有 `notes.md`；点它，被改的那一行就在右边

侧栏状态不参与断言：一个回合结束后它回到 `Idle`，不是 `Done`。终态只认页面里的
`Finished`。

### 登录入口（`sign-in-gate.e2e.ts`）

1. 用例先在浏览器里写入一个会被 server 拒绝的访问令牌。
2. 用例打开一条新的登录链接。页面先用已存的访问令牌探测；server 拒绝后，页面兑换
   地址里的登录票据。
3. 侧栏出现，地址里不再带票据。

这条用例证明：已存访问令牌被拒绝时，页面不会把仍然有效的登录链接判为过期。

### Bot 删除（`bot-delete.e2e.ts`）

四条用例都在视图或会话的 observer 仍挂载时删除 Bot：分别从 Bot 设置页删除有、无归属
会话的 Bot，以及在 Capabilities 隐藏空闲会话或草稿会话时从侧栏删除。确认删除后，它们
断言没有携带已删除 Bot 或 Session id 的 `bot/get`、`session/getSession`、transcript
或 resource 读取请求，并且没有非 2xx 响应、错误 Toast、console error 或 page error。

每条用例先等 `bots.changed` 的 `deleted` WebSocket frame，再等随后的 `bot/list` 响应
完成，然后断言控制台干净。不要用固定延迟替代这个同步。

请求序列也是一条断言：恰好 1 次非流式的标题请求、2 次流式的正文请求（先要工具、再回答）。标题和主回合并发，所以只数次数，不咬死顺序。

### 审批策略（`approval-policy.e2e.ts`）

三条用例各证明一条接缝：策略存得下、运行读得到、界面按它决定问不问。

1. 编辑档：发一句话让模型改文件；工具真的跑了，文件落盘，回合收尾，没有审批卡。
2. 只读档：同样的场景，工具被拒绝，回合照样收尾，文件一个字都没变，没有审批卡。
3. 定时器：会话里存的是编辑策略，定时器唤起的运行没人看着，也没有任何一层收紧它；
   改动直接落盘，不出现审批卡——没人发起的运行用的就是会话存的那一档。

第 3 条要等满一分钟（定时器下限），再等扫描循环唤醒会话，所以它的超时比别的用例长。

行为矩阵（四个策略 × 五个类别，宿主规则与 hook 的折叠）不在这里：那部分归
`packages/agent/tests` 的表驱动用例。hook、MCP 注解、子代理、fork、压缩都够不到这套
现场，写在这里只会变成假证据。

### 排队的两条消息由一次运行回答（`batching.e2e.ts`）

用户在一次运行里把两条消息排进队列，运行器下一次一起领走，只回答一条。

它必须先制造一个「运行还没结束」的窗口。没有静默窗口，第一条消息会立刻起跑，后两条
只有在第一次运行还在跑时选中「排队」，才会落在同一次领取里。所以现场的剧本是
`slow-answer`：首块延迟 3 秒，够输两条消息。

断言分两层：界面上是三条用户消息、两个 `Finished`、队列清空；假供应商那边是两次流式
请求。只看界面只能证明用户看到一条回复，数请求才证明只跑了一次模型循环。

### 完成通知（`job-notice.e2e.ts`）

场景 `job-notice` 让模型要一条后台命令（`sleep 5; echo done`）。命令活得比第一个回合长，所以：

1. `Bash` 行出现，后台任务真的起来了
2. 第一个回合收尾，仍是 `Finished`
3. 任务结算，通知落进收件箱，空闲会话被唤醒
4. 会话里出现通知按钮（标签 `Job finished`）：弹窗里带命令与终态 `[status: completed, exit code: 0]`，`done` 在可滚动的等宽块里
5. 通知不是用户气泡，不给复制与重新生成；Esc 关闭弹窗，焦点回到通知
6. 被唤醒的那个回合自己跑完，`Finished` 变成 2 个

流式请求是 3 次：要后台命令、第一个回合作答、被唤醒的回合作答。非流式只断言「有」：通知本身也是一个 user 回合，标题生成会为它再问一次，问不问不是这条用例要证明的事。

### 子代理（`subagent.e2e.ts`）

场景 `subagent` 让模型派一次活，子代理 1.5 秒后才开口。父会话与子代理问的是同一个假供应商、同一个模型，而且都是流式，所以场景靠请求体区分它们：子代理的系统提示里有一句话，父会话的提示里没有（`when.bodyContains`）。

1. `Subagent` 行出现
2. 第一个回合收尾——`Finished` 是 1——而且报告原文还没出现在页面上：调用在子代理还在跑的时候就返回了
3. 子代理落定，出现通知块（`role="note"`，标签 `Subagent finished`），带着报告原文；落定抬头留在长通知里
4. 短通知块里没有按钮，和后台任务的短通知一样
5. 空闲会话被唤醒并作答，`Finished` 变成 2 个；答案引用了报告，而它来自通知，不是第二次工具调用

流式请求是 4 次：派活、父会话作答、子代理作答、被唤醒的那个回合作答。用例还断言只有一次请求带着子代理的提示：子代理是自己跑的一轮，不是同一轮里的第二次调用。

`Stop` 的两个答案不在这里。它们由 `packages/agent/tests/runtime`、`packages/agent/tests/subagent/subagent-factory.test.ts` 以及[人工验收](subagent-acceptance.zh.md)覆盖。

### 子代理审批（`subagent-approval.e2e.ts`）

场景 `subagent-approval` 让父会话把一次调用委派给某个 MCP 服务器的工具。只有 MCP 工具
会要求审批：内置工具在任何策略下都不问。现场给默认 Bot 挂一个 stdio 服务器
（`e2e/fixtures/approval-mcp.mjs`），它的工具不带任何注解，而 Bot 没开自动批准，
所以宿主在执行它之前会先问。

这条用例跑两遍：浅色一遍，深色一遍。

1. 父会话的回合结束。后台停靠条上方出现一条：子代理名字、按 `guard · destroy` 写的工具
   名，以及 `允许` 和 `拒绝`。
2. 子代理那一行写 `Awaiting review`。不出现通知块：子代理还没结束，父会话不能把这次
   提问当成报告读。
3. 工具入参收在 `入参` 控件后面。点开是 `record-1`，也就是工具真正会收到的那个参数。
4. 停靠条里的子代理标记写出等候状态：无障碍名字里带 `waiting for approval`，
   颜色不是唯一的信号。
5. 在条上按 `允许`。子代理执行工具、汇报，通知块带着报告出现，条消失。
6. 被唤醒的那个回合作答，说明父会话读到了报告。
7. 请求序列证明子代理自己跑了两轮：一轮发问，一轮执行被批准的调用。

还有两条用例把两个入口钉在同一个答案上。一条先打开子代理的记录，在视图里按 `允许`；
另一条在视图开着的时候改在条上按 `允许`，然后断言视图自己的按钮消失。没有后一条，
视图会一直留着一个已经没人等的 `允许`。

每条用例的预算是 120 秒；每一场大约 20 秒。

### Trace View（`trace-view.e2e.ts`）

一条已结束的运行使用默认场景。用例发送一句会改动一个文件的消息。

1. 展开会话面板并添加一个新标签页。新标签页面提供 `Trace`。
2. 选择 `Trace`。Trace View 显示 `edit-file` 跨度及其父跨度。
3. 选择 `Self` 和 `Tools` 筛选。`edit-file` 跨度仍在列表中。
4. 搜索一个不匹配任何跨度的值。页面显示 `No matching spans`。选择 `Clear filters`。
5. 选择 `edit-file` 跨度。详情面板打开。`Request` 标签显示 `Input`。`Response` 标签显示 `Output`。

### 定时器（`timer.e2e.ts`）

场景 `timer` 让模型排一个 60 秒的跟进，然后停在这里。它真的等满一分钟：

1. 第一个回合收尾，`Finished` 是 1 个，会话回到空闲
2. 到点后扫描循环把定时器换成收件箱里的一行，空闲会话被唤醒
3. 会话里出现通知块（`role="note"`，标签 `Timer fired`），正文带着模型当时写下的备注
4. 通知块里没有按钮——它不是用户气泡
5. 被唤醒的那个回合自己跑完，`Finished` 变成 2 个

扫描间隔在 e2e 里降到 1 秒（`AIFY_TIMER_SCAN_MS`），否则最坏要等满两个周期、超过用例上限。定时器自己的 60 秒下限不动：那是契约，用例就该真的等。

流式请求是 3 次：排定时器、第一个回合作答、被唤醒的回合作答。

### 自动化（`automation.e2e.ts`）

场景 `automation` 应答标题生成和那次运行。这条用例证明的是日程从来没有的运营路径，而且
不等墙钟：`立即运行` 和计划触发走同一个事务，即使触发窗口还没开始。

1. `New Session` 下面的「自动化」按钮在主内容区打开页面，侧栏留着，会话列表还在
2. Compact 触发编辑器选择 Monthly，把日期设为 15，并打开一个开始和结束都在 2099 年的触发
   窗口。模型必须选，因为这个 Bot 没有默认模型
3. 用例从接口读新建的行：规则是每月 15 日，两端窗口边界都已存储。列表里出现它，但还没有
   文件夹：`GET /api/openapi/automations/folders` 返回 0 条
4. `立即运行` 起一次运行。侧栏长出「自动化」分组，文件夹里是标题为
   `YYYY-MM-DD HH:mm · <摘要>` 的那次运行。用例编辑这条自动化任务时，可编辑的概览又显示
   月度规则和两端窗口边界
5. 这次运行自己落定，所以文件夹把它算作未读；用例从接口读这个计数。展开文件夹，运行当会话
   打开：会话里有通知块（`Automation fired`），也有这次运行产出的回答
6. 文件夹菜单只有一项「打开自动化任务」。用例停在运行会话上，所以只有点这一项才能回到页面，
   地址里随即带上 `automationId`
7. 页面把地址点名的那一行标出来，而且只标那一行：它带着 `aria-current="true"`
8. 页面占住主内容区，原先那次运行仍挂载在后面：它的通知块还在页面上但不可见，再点它那一行
   就能读回对话，不需要刷新

一次运行几秒钟就落定，所以用例先从接口读到它落定，再打开它：这条用例讲的是读一次跑完的
运行。断线重连后的实时流归 `session-reconnect.e2e.ts` 管。

第 3 步要带 `Authorization: Bearer`：这条读的路径和别的接口一样要凭据。

### 发件箱（`outbox.e2e.ts`）

场景 `outbox` 只有一次不需要工具的作答：跑完就有话要带给用户。这条用例和别的不一样，
它不开页面：

1. 用例扮演桌面主进程那条连接：连上 `/api/ws`，发 `outbox.subscribe`
2. 用接口开一条会话、发一句话，运行器把这个回合跑完
3. 落定两秒之后通知推过来：正文取那个回合的最后一段文字，标题是会话标题
4. 回执发回去
5. `GET /api/openapi/outbox/state` 说：没有等着投的行，推过一条，有连接在等
6. 再等三个扫描周期也没有第二批——同一行只推一次

不开页面是有意的：页面一收到 `run.end` 就把会话标成已读，而「有人看了」正是不该弹
通知的理由。要验的正是反面，所以用例得自己扮那个没在看的人。

桌面进程跑不进 Playwright，所以第 1、3、4 步由用例自己做。它说的是同一份协议
（`@workspace/shared/ws-protocol`），协议一改，它和桌面一起红。

### 隐藏窗口（`outbox-hidden.e2e.ts`）

桌面「关窗」只是 `hide()`，页面还在，也会收到 `run.end`。这条用例补上
`outbox.e2e.ts` 不看页面所覆盖不到的那一半：

1. 页面建项目、开会话、发一句话；场景是 `slow-answer`，首块延迟三秒
2. 运行落定前把文档切到 hidden——Electron 隐藏窗口时 Chromium 给的就是这个状态
3. 回合落定后通知仍推过来，会话还是 `done`
4. 恢复可见后页面补做标记已读，会话变 `idle`

隐藏时标记已读，投递器就会以为有人看过，系统通知永远不弹。标记已读因此以页面
可见为准，不是以页面存在为准。

### 第二轮产物（`artifacts-wave2.e2e.ts`）

这个文件有五条用例：

1. 用例在元素上添加图钉批注。输入框保留已有草稿，待处理的预填不会发送消息；选择「替换」后，草稿含唯一一组不可信数据边界。重新加载后，已发送的图钉仍为已发送。
2. 用例在产物里填写输入框。交互后，实时上下文更新到达 API；下一轮假模型回合从提示词读到这个值。
3. 可信宿主询问 AI 授权。用例确认弹窗位于沙箱之外，拒绝一次调用、允许一次调用、撤销授权，再拒绝下一次调用。
4. 用例导出默认的 `.html` 文件，在浏览器离线模式下用 `file://` 打开。React 计数器从 0 变成 1，页面不发 HTTP 请求。
5. 一条测试夹具 `ui.fileViewers` 插件在「产出」和「文件」视图通过 `/__file` 读取 `.slides.md` 文件。操作者在插件和内置预览之间切换。

## 查看现场

默认情况下，成功后会清理临时现场；失败时会保留现场：

```text
.e2e/
├── results/                 # Playwright 的 trace 与截图
└── runs/<时间戳>/
    ├── logs/api.log         # API 进程的 stdout，登录链接与启动恢复都在里面
    ├── logs/web.log         # Vite 的 stdout
    ├── db/app.db            # 这一场用的数据库
    └── project/             # 临时仓库与改过的文件
```

打开 trace：`vp exec playwright show-trace .e2e/results/<用例>/trace.zip`。

要查看成功用例的日志、数据库、临时仓库、截图和 trace，设置 `E2E_KEEP_ARTIFACTS=1`：

```bash
E2E_KEEP_ARTIFACTS=1 vp run e2e
```

成功用例的现场也会留在 `.e2e/runs/<时间戳>/`，trace 和截图在 `.e2e/results/`。
不设置这个变量时，成功用例仍会清理现场，trace 和截图仍只在失败时保存。

## 它是怎么搭起来的

`e2e/harness.ts` 每次跑都做一遍：

- 造临时目录、临时 SQLite、临时 `HOME`，所以不碰你的 `~/.aify-zero`
- `git init` 加一次提交，改动视图才有基线
- 起假供应商（在测试进程内），起 API 子进程，起 Vite dev server，端口都是系统挑的
- 用 Bearer 令牌把供应商写进设置，走的是公开接口，不塞数据库

用例只认用户看得见的东西：文字、按钮名、文件内容。页面里的类名和 DOM 结构不在断言范围里。

## 三个坑

1. **地址栏不反映路由。** `app.tsx` 用内存历史，`page.goto("/sessions/x")` 只会落到 `/sessions`。要换页面就点击。
   面板收起时里面的内容是 `inert`：不先点入口展开，里面的按钮点不动，点击会一直等到超时。
2. **`Start a session`、`Working`、`Finished`、`Approve` 是硬编码英文。** 切到中文也不变。哪天它们进了 i18n，断言会红——应该红，改断言就是。
3. **假供应商的 `toolCall` 只是「能被客户端解析回同一个工具调用」。** 协议级测试
   （`packages/agent/tests/testing/tool-call.test.ts`）证明的是这一点，它不证明假
   供应商与真供应商同形——那种漂移要靠录制回放（`replay`）才发现。

## 加一条用例

`e2e/` 目录一个用例一个文件；这一页讲接缝，不讲清单。
要加审批路径
（`write-file`、MCP 工具）时：

1. 在 `packages/agent/scenarios/` 加一个场景，用 `toolCall` 要那个会询问的工具
2. 在 `e2e/` 加一个 `*.e2e.ts`，用 `startStack({ scenario: "..." })` 换剧本，
   点 `Approve` 后继续断言
3. MCP 工具要用 harness 里的 `addDefaultBotMcpServer` 挂一个 stdio 脚本。工具必须不带
   注解：带 `readOnlyHint` 宿主会直接放行，用例就什么都证明不了。参照
   `e2e/fixtures/approval-mcp.mjs`。
4. 用例预算仍是 120 秒，仍然不重试

它不进 `vp run ready`：那是「提交前几秒跑完」的东西，端到端是三分钟的东西，混在一起两个都会坏。

浏览器界面改动仍需要浏览器用例在 CI 上有覆盖。能力中心插件 UI（`packages/ui/src/blocks/capabilities/**`、
`routes/_shell/capabilities/**`）有独立的条件任务 `Capabilities E2E`，配置在
`.github/workflows/ci-capabilities.yml`：只有改动这些路径的 PR 才运行
`vp run e2e e2e/plugin-capabilities.e2e.ts`。本地可用
`vp exec tsx docs/verify-aify-zero/scripts/drive-plugins.ts` 按同一旅程做可重复验收。
