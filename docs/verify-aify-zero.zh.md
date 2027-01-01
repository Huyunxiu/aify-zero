# 验证 Aify Zero

> 中文副本。以 [`verify-aify-zero.md`](./verify-aify-zero.md) 为准。

接活验收、回归排查，或者合并一个会动到用户可见面的改动之前，看这一页。

一个真实现场、一张特性地图、一处放证据。自动化用例证明其中一部分；这一页证明跑起来的
应用，走人真正会碰的那一层。

主表面是网页应用：浏览器里的 React 外壳，对着真正的 API 服务。次表面是桌面外壳（同一份
网页构建装进 Electron）和 API（`/api/rpc/...`、`/health`）。这一页驱动网页应用。

桌面外壳走单独的启动路径：它加载 `aify-app://app/` 并暴露 `window.aifyDesktop`。使用
`docs/verify-aify-zero/scripts/desktop-scene.ts` 的共享辅助脚本，步骤见
[桌面端验收](development/desktop-acceptance.zh.md)。

这个文件就是 `/setup-verify` 读的入口。`docs/verify-<app>.md` 这个命名就是识别规则，别改。

## 起场

在仓库根目录：

```bash
CI=true vp install --frozen-lockfile
vp run doctor                       # 原生包和 Playwright 浏览器
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

现场脚本会起好并一直持有这些东西：

- `.e2e/runs/<时间戳>/` 下的临时 `HOME`、数据库和项目；
- 一个假供应商进程，剧本由 `--scenario` 选；
- 真正的 API 进程，端口随机空闲；
- Vite dev server，端口随机空闲；
- 一条已写入的供应商 `Fake`，模型是剧本声明的那几个（剧本不声明就是 `fake-fast`）。

等这一行。它就是就绪信号：

```
[verify] ready
```

脚本还会写 `.e2e/verify/current.json`，并打印四个事实：

```
[verify] scenario=<名字>
[verify] runDir=<...>/.e2e/runs/<时间戳>
[verify] login=http://127.0.0.1:<网页端口>/?ticket=<票据>
[verify] api=http://127.0.0.1:<端口>
```

在浏览器打开 `login` 就登进去了。那条链接用票据换到该设备的访问令牌；票据换一次就作废，
十分钟后也过期，所以终端里的旧链接、`current.json` 里的旧链接通常已经花掉了。给记录里的
现场补一条新的：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts link
```

它会打印新链接，并写回 `current.json`。`drive.ts` 自己签发链接，自动验收不依赖记录里
那一条。

API 启动时打印的 `[auth] sign in:` 是同一个形状，但现场在播种时会把它花掉。那行只用来
看服务端打印的格式；入口是 `login`。独立启动的服务器打印同样的行，没有人先花掉它。

git worktree 里没有 `.e2e/` 目录，而 Chromium 需要浏览器缓存与解包出来的库。可以从主检出运行驱动器，
或把两个变量指向它：

```bash
PLAYWRIGHT_BROWSERS_PATH=<主检出>/.e2e/browsers \
LD_LIBRARY_PATH=<主检出>/.e2e/sysroot/usr/lib/x86_64-linux-gnu \
npx tsx <driver>.mts
```

现场本身仍在 worktree 里跑，所以它的运行目录与证据留在这个分支旁边。

现场给它启动的进程设好 `AIFY_DATA_DIR` 和 `HOME`，所以它读写不到真正的 `~/.aify-zero` 数据。
在 shell 里导出这个变量改变不了这一点：现场会覆盖它，一趟验收要用的值在 `current.json` 里。

### 剧本

一个现场从头到尾只用一个剧本。按特性挑：

| 剧本                         | 假模型做什么                                      | 需要它的特性 |
| ---------------------------- | ------------------------------------------------- | ------------ |
| `edit-then-answer`           | 改 `notes.md`，然后回答                           | 审批、设置   |
| `session-delete`             | 把前两个会话命名成 `Session one` 和 `Session two` | 会话生命周期 |
| `slow-answer`                | 第一块内容等 3 秒                                 | 输入框与队列 |
| `subagent`                   | 起一个委派，1.5 秒后回报                          | 子代理视图   |
| `subagent-continuation`      | 委派之后，在第二轮里读一条排队的话                | 子代理续跑   |
| `job-notice`                 | 后台跑 `sleep 5; echo done`                       | 后台任务     |
| `timer`                      | 排一个 60 秒后的跟进                              | 定时器       |
| `artifacts-and-deliverables` | 呈现静态 Outputs 和交互式 React 产物              | 产物         |
| `artifact-workbench`         | 呈现图库和 Markdown 报告，然后修改报告并呈现 v2   | 产物         |
| `artifact-v2-html`           | 呈现静态 HTML Deliverable，然后修改 CSS 并呈现 v2 | 产物         |

剧本在 `packages/agent/scenarios/`。`--scenario` 填那里的文件名，不带 `.json`。若取值是绝对路径、含 `/`
或以 `.json` 结尾，则按当前目录解析成路径读取，因此一次性脚本可以放在 `/tmp`。

某个特性需要的剧本形状和共用脚本不同时，把剧本放在 `docs/verify-aify-zero/scenes/` 下，
把路径交给 `--scenario`，例如
`--scenario docs/verify-aify-zero/scenes/side-session.json`。特性地图里写明它需要的路径。

表里列的是已登记特性需要的剧本；目录里还有更多。

只有 API 的底层核验仍可使用辅助脚本。插件 local-link 现在也有网页入口
（Capabilities → Plugins → Local link），其验收走浏览器与脚本两条路径：
`vp exec tsx docs/verify-aify-zero/scripts/plugin-local-link.ts` 继续通过公开 RPC 验证
账本与运行事实，而 `docs/verify-aify-zero/scripts/drive-plugins.ts` 通过真实浏览器验证
引导与重载。两者的证据都写到 `.e2e/verify/evidence/`。

驱动小贴士：登录链接只能兑换一次。在同一个现场重跑失败步骤时用 `scene.ts link` 重签；
需要另一个假供应商剧本时，用 `--fresh` 启动一个干净现场（它先停止已记录的现场）。

## 体检

```bash
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

它读 `.e2e/verify/current.json`，按顺序查：

1. 记录里的现场进程还活着；
2. 带记录令牌的 `GET /health` 返回 `200`；
3. 不带令牌的 `POST /api/rpc/lang` 返回 `401`（`/health` 对所有人开放，因为壳在拿到令牌之前要先探一次 origin）；
4. 网页源返回 `200`；
5. 登录链接返回 `200`；
6. `.e2e/verify/evidence/` 可写。

任何一项失败都以非零退出，并给出日志路径。每次失败之后先跑体检，再怪应用：现场死了、
链接过期了、端口看错了，能解释大多数红。

## 开车

自动走一个特性：

```bash
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
```

它需要特性点名的现场（这一条要 `session-delete`）。现场跑的是别的剧本时，它会停下并
给出正确的 `scene.ts` 命令。它用无头 Chromium 走一遍，每个状态写一张截图，并通过 API
核对持久化的副作用。

一个现场只够走一趟，走成功也一样：假供应商会把剧本里的每条规则消费一次，所以对同一个
现场再跑一次驱动会得到 `fake provider: the scenario ran out of rules`。驱动器自己签发登录
链接，十分钟的票据限制不到它，限制它的是剧本。每跑一次驱动就起一个新现场。失败的那趟还会
留下它建的会话，于是驱动器会拒绝这个现场：停掉现场，再起一个新的。

手工走：打开登录链接，照特性文件走。每个文件四节：子特性、人以什么路径到达、怎么驱动、
坑。

需要不止一个假供应商剧本的特性自带辅助脚本：一个录好的现场只服务一个剧本，所以没有哪个
现场能走到这种特性。辅助脚本为每个用例各起一套现场，自己写证据，不依赖 `scene.ts` 记录的
状态。用例名与确切命令写在特性文件里。运行时扩展协议是第一个：
`docs/verify-aify-zero/scripts/extension-protocol.ts`，workbench 的检查在
`docs/verify-aify-zero/scripts/storybook-check.ts`。运行护栏也自己启动现场：
`docs/verify-aify-zero/scripts/run-guard.ts`。

特性文件在 `docs/verify-aify-zero/features/`。从 [features/README.md](verify-aify-zero/features/README.md) 开始。

两种走法共用的稳定选择器：

| 位置         | 选择器                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| 输入框       | `getByRole("textbox", { name: "What would you like to know?" })`                                     |
| 发送         | `getByRole("button", { name: "Send", exact: true })`；生成中且草稿非空时，由 `Queue` 和 `Steer` 取代 |
| 停止         | `getByRole("button", { name: "Stop", exact: true })`（旁边还有 `Stop options`）                      |
| 新建会话     | `getByText("New Session", { exact: true })`                                                          |
| 会话行       | `getByRole("button", { name: /<标题>/ })`                                                            |
| 删除菜单     | `getByRole("menuitem", { name: "Delete" })`                                                          |
| 空白态       | `getByText("Start a session", { exact: true })`                                                      |
| 回合收尾     | `[data-slot="assistant-message"][data-turn-status="done"]`                                           |
| 步骤链标题   | `getByRole("button", { name: /^Worked for / })`；只有跑过步骤的回合才有                              |
| 浮出的子代理 | `[data-slot="surfaced-subagent"]`                                                                    |
| 审批档位     | `getByRole("button", { name: "Edit", exact: true })`                                                 |
| 模型选择器   | `getByRole("combobox").filter({ hasText: "<模型 id>" })`；它自己没有名字                             |

## 取证

证据放在 `.e2e/verify/evidence/<时间戳>/`：

- 每个命名状态一张 PNG（`01-home.png`、`03-settled.png`、`05-deleted.png`……）；
- `drive.log`：每一步、会话 id、API 核对结果；
- `console.log`：这一趟的浏览器控制台错误和页面错误。

截图证明人看到了什么。一趟验收还要有副作用：磁盘上的文件、刷新之后那一行仍然不在、
API 拒绝那个已删的 id。两样都写进提出改动的那个单子。

证据还必须能反向成立：说出行为消失时会改变的那个观察。通过与失败看起来一样的探针
什么也证明不了。

现场日志留在 `.e2e/runs/<时间戳>/logs/api.log` 和 `web.log`。现场失败时会自动保留。
现场的数据目录是 `.e2e/runs/<时间戳>/data`；步骤记下的摘要背后的请求体就在里面
`sessions/<id>/requests/<sha256>`。

## 收尾

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts stop
```

脚本给记录里的进程发信号；现场会停掉它的 API、网页和假供应商子进程，并保留
`.e2e/runs/<时间戳>` 当证据。只有进程真的没了，它才删 `.e2e/verify/current.json`。

- 只停记录里的 pid。别按进程名杀：Vite 子进程属于这个现场，而另一个 checkout 也可能
  开着 dev server。
- 永远不删 `.e2e/verify/evidence/`。
- pid 已经死了的过期状态文件，下一次 `stop` 会顺手删掉。

## 隔离

两个现场可以同时跑：脚本取空闲端口，每个现场一份 `HOME`、数据库和项目。但脚本只在
`.e2e/verify/current.json` 里记最新的一个，所以自动走的时候一次只用一现场。要第二个，
把 `current.json` 拷到别处指过去，或者两趟一前一后跑。

## 加特性

在 `docs/verify-aify-zero/features/` 下加一个文件，写齐四节，并在索引里加一行。有自动化检查就点名，没有就
说没有。打不开的条目是文档 bug：修掉或删掉。

现场跑出坏行为，就当作产品回归上报。不要为了让指南变绿而改指南，也不要从这个指南去改
产品代码。
