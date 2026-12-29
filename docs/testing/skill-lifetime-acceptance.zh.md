# 技能生命周期验收

> 中文副本。以 [`skill-lifetime-acceptance.md`](./skill-lifetime-acceptance.md) 为准。

技能这条链路变动时读这一页：`SKILL.md` 怎么被读、`load-skill` 与 `read-file` 往对话里放了什么、
压缩之后什么还在。自动化用例按接缝各自覆盖一段：`packages/agent/tests/skill/skill-manager.test.ts`
管扫描，`packages/agent/tests/tools/skill-parity.test.ts` 管两个读取入口，
`packages/agent/tests/compaction/retained-skills.test.ts` 管 checkpoint 带走什么。这一页管自动化碰
不到的四件事：真的模型决定去加载技能、运行中会话里真的压一次、Bot 设置页、以及容器后端。

改动涉及这些再合并。结果写回提出改动的那张 issue。

## 布置现场

优先用 [`docs/verify-aify-zero.md`](../verify-aify-zero.md) 那个场景脚本。它起一套临时 `HOME`、数据库、
项目、一个假供应商、API 和 web，能开的时候打印 `[verify] ready`：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

打开它打印的 `[verify] login=` 链接。

第 1、2 段用指南目录下的 `scenes/skill-lifetime.json`：假模型先加载 `tdd`、回答、再加载一次
`tdd`，并且应答 `/compact` 发出的那次摘要请求。用
`--scenario docs/verify-aify-zero/scenes/skill-lifetime.json` 指定它。这个场景有七条规则，够跑一遍完整
流程；第七个请求会回 `the scenario ran out of rules`，那就是该重起一个现场的提示。

**手工现场，给第 1、2 段。** 终端 1：

```bash
AIFY_DATA_DIR="$PWD/.data" AIFY_API_PORT=18099 AIFY_WEB_PORT=3101 vp run dev
```

`AIFY_DATA_DIR` 放在仓库里。默认是 `~/.aify-zero`，沙箱化的 shell 在那儿建不了目录。端口被占就换
一组，下面跟着换。

终端 2，挡在供应商前面，这样模型请求能读回来。把 `<upstream>` 换成供应商端口 —— 假供应商是
`4030`：

```bash
node -e 'const http=require("http"),fs=require("fs");http.createServer((req,res)=>{let b="";req.on("data",c=>{b+=c});req.on("end",()=>{fs.appendFileSync("/tmp/model-requests.jsonl",b+"\n");const up=http.request({host:"127.0.0.1",port:<upstream>,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});up.end(b)})}).listen(4041)'
```

把供应商的 baseURL 指到 `http://127.0.0.1:4041/v1`。API 发给模型的每个请求都会作为一行 JSON 追加进
去。

## 体检 — 这个实例值得开

场景脚本这一边：

```bash
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

手工现场这一边：

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18099/api/bots   # 401
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3101/           # 200
grep -c 'listening on' /tmp/dev.log                                       # 1
```

API 回 `401` 是对的：进程活着，它在等一个会话。把 API 打印的登录链接（`[auth] sign in: …?ticket=…`）
在浏览器里打开。web 端口回 `200` 但 API 不在不算就绪：那只是 Vite 在发一个开不了会话的页面。

## 第 1 段 — 已加载的技能扛过一次压缩

播一个假模型会点名的技能，放在 Bot 自己的技能目录里。每个会话都会扫那里，而场景的项目只是一个
git 仓库、不是一条 Project 记录，所以播在项目下的技能根本扫不到：

```bash
DATA=$(node -p 'require("./.e2e/verify/current.json").dataDir')
mkdir -p "$DATA/bots/default/skills/tdd"
{
  printf -- '---\nname: tdd\ndescription: Red, green, repeat.\n---\n# TDD\n\n'
  for step in $(seq 1 40); do printf 'Step %s: write the test before the code.\n\n' "$step"; done
} > "$DATA/bots/default/skills/tdd/SKILL.md"
```

进会话之前，先给假模型配一个上下文窗口，并把自动压缩让开。手工压缩只有在历史超过压力阈值时才会
执行，而默认的自动压缩在同一时刻就会先压掉，`/compact` 于是无事可做。

- 设置 → 供应商 → 那个假供应商 → `fake-fast` → **context window** 填 `20`。这个字段的单位是
  **千 token**：`20` 是两万 token，填 `20000` 会变成两千万、永远不触发。窗口小于等于 16,384 的
  reserve 会一点空间都不剩、直接禁用压缩。
- Bot 设置 → 压缩 → **关掉自动压缩**，**保留最近 token** 填 `4000`。

然后在会话里：

1. 发两条长消息，各几千字，让历史越过约 3,600 token 的阈值。场景对它们都回 `Understood.`。
2. 发 `load the skill tdd`。对：步骤链里出现 `load-skill` 步骤，结果是整段正文，带
   `Skill directory:` 行，没有 `<skill_resources>` 块 —— 这个技能只有一个文件。
3. 在输入框的 `/` 命令菜单里选 `/compact` —— 它是菜单项，不是打出来的文本。对：出现压缩步骤，
   随后那条回答是摘要。

   场景里每一步都有按文本认领的规则，所以多发的填充消息会被回答，而不是吃掉下一步要用的那条规则。

4. 发 `load the skill tdd again`。

对：第二次 `load-skill` 的结果只有一行 ——
`Skill "tdd" is already loaded above. Its instructions are still in force.`

这一行不只是去重的证明，也是压缩的证明。去重检查读的是对话，而压缩之后对话里能放这个块的唯一
位置就是 checkpoint 的 `<retained-skills>`。第 3 步又给出整段正文，说明 checkpoint 把技能丢了。

错：正文整段又来一遍。模型于是只能靠摘要干活：它记得步骤，不记得规则，而且没有任何东西提示这
一点。

## 第 2 段 — 同一个技能只加载一次

第 1 段的第 3 步就是上半段：同一个技能只加载一次，第二次结果只有一行。

下半段是跨工具那一条，需要一个会照路径办事的模型，所以走手工现场加真实供应商。让模型按
`load-skill` 结果里 `Skill directory:` 那行给出的绝对路径去读这个文件。

对：出现 `read-file` 步骤，它产出的块与 `load-skill` 那个逐字节相同：同一个开标签、同一段正文、
同一行 `Skill directory:`。`read-file` 没有去重，所以正文确实会来第二次；要紧的是两个入口给出同
一个形状。

随附的 `skill-lifetime` 场景没有 `read-file` 规则，所以这半段跑不了：场景文件写不出一个每台机器
都不一样的绝对路径。

错：两个块正文前后的空行不一样，或者 `read-file` 那个带着 front matter 和行号。那正是
`packages/agent/tests/tools/skill-parity.test.ts` 看着的漂移。

想直接数正文出现次数，就用下面的手工现场加日志代理，确认整块只出现一次：

```bash
grep -o '<skill_content name="tdd">' /tmp/model-requests.jsonl | wc -l   # 1
```

## 第 3 段 — Bot 页把坏掉的技能点名

播一个没有 description 的技能：

```bash
mkdir -p "$AIFY_DATA_DIR/bots/default/skills/plain"
printf '# Just a body\n' > "$AIFY_DATA_DIR/bots/default/skills/plain/SKILL.md"
```

用场景脚本时，`AIFY_DATA_DIR` 是 `current.json` 里的 `runDir`，播种按那个路径。

重启 API，打开 Bot 设置页，进 **Skills**。

对：区块标题上带 `1 个问题`，`plain` 那一行带「缺少 description」那句。同一行不在模型看到的目录
里：问模型有哪些技能，它不报 `plain`。明确点名，它仍然能加载。

错：计数是 `0`，或者那一行不在页面上，或者 `plain` 出现在模型读的目录里。

## 第 4 段 — 容器后端读得到全局技能旁边的脚本

仅 macOS，且装好容器运行时。挑一个带脚本的全局技能，例如 `~/.agents/skills` 下的
`modern-web-guidance`。

把 Bot 的沙箱适配器换成 `apple-container`，重启 API。开会话，加载该技能，让模型跑其中一个脚本。

对：脚本跑起来。错：工具报 `SandboxPathDeniedError`，指向挂载之外的技能目录。扫描是用 `node:fs`
读 `SKILL.md` 的，沙箱看不到这次读，于是正文到了、旁边的脚本没到 —— 只看正文，这像是过了。

把 `~/.aify-studio/skills`、`~/.agents/skills`、`~/.claude/skills` 放进只读挂载、和 Bot 自己的技能
目录并排的，就是 `skillReadOnlyDirs()`。

## 自动化孪生

| 段  | 覆盖同一接缝的用例                                                                                  |
| --- | --------------------------------------------------------------------------------------------------- |
| 1   | `packages/agent/tests/compaction/compact.test.ts` —— checkpoint 带走块；技能很重的历史照样压得动    |
| 2   | `packages/agent/tests/tools/load-skill.test.ts` —— 已加载；`skill-parity.test.ts` —— 两个入口一个块 |
| 3   | 路由层没有用例；`skill-manager.test.ts` 覆盖诊断，`bot-skills-section.tsx` 负责显示                 |
| 4   | `packages/sandbox/tests/apple-container.test.ts` —— 挂载之外读取被拒                                |

## 写这一页时的状态

在 Linux 上用上面的命令起过手工现场，也跑过体检：`/api/bots` 回 `401`，web 回 `200`，登录链接已打
印。场景脚本没有跑过；`skill-lifetime` 场景单独对着假供应商验过：第 1 到第 6 条规则依次给出标题、
第一次 `load-skill` 调用、回答、摘要、第二次 `load-skill` 调用、回答。第 1 到第 4 段**没有**在应用
里跑过：第 1、2 段需要浏览器来发消息，第 3 段需要已登录的会话，第 4 段需要 macOS 和容器运行时。
不要把这一页当成通过记录：它是路线。

## 记录结果

把每段的通过或失败写进 issue。失败时附上 `/tmp/model-requests.jsonl` 里对应的模型请求，以及错的
那个观察点。

## 收尾

`Ctrl-C` 关掉两个终端。有进程活下来就按端口找它、停那一个：

```bash
ss -ltnp | grep -E ':18099|:3101|:4030|:4041'
kill <pid>
```

等 issue 拿到需要的证据之后，再删 `"$PWD/.data"`、播进去的 `plain` 技能和
`/tmp/model-requests.jsonl`。
