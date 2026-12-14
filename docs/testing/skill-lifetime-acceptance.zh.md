# 技能生命周期验收

> 中文副本。以 [`skill-lifetime-acceptance.md`](./skill-lifetime-acceptance.md) 为准。

技能这条链路变动时读这一页：`SKILL.md` 怎么被读、`load-skill` 与 `read-file` 往对话里放了什么、
压缩之后什么还在。自动化用例按接缝各自覆盖一段：`packages/agent/tests/skill-manager.test.ts`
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

第 1、2 段需要一个会决定调 `load-skill` 的模型，而 `packages/agent/scenarios/` 里没有哪个场景会这么
做。在补上之前，这两段用真实供应商加下面的手工现场跑；补一个场景文件（放在指南的 `scenes/` 目录下）就能把 key 去掉，那是后续动作。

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

本段需要真实供应商。加载一个正文值得留住的技能：在输入框里点名，或者直接让模型去加载。确认回复
里出现 `load-skill` 步骤。

发 `/compact`（或 `[@compact](command://compact)`）。

再问一个答案就写在这个技能正文里的问题。

对：模型照着技能答，而且 `/tmp/model-requests.jsonl` 里有压缩后的那次请求。搜一下：

```bash
grep -c '<retained-skills>' /tmp/model-requests.jsonl   # 1 或更多
grep -c 'Skill directory:' /tmp/model-requests.jsonl    # 1 或更多
```

错：请求里只有 `<compacted-summary>`，没有 `<retained-skills>`。模型于是只能靠摘要答：它记得发生
过什么，不记得该怎么做。这正是本段要抓的失败，而且是静默的 —— 不报错，答案也不空。

一次加载超过四个技能的会话保留最近四个，并写明：

```
(2 more skills were loaded earlier and are not repeated here. Load one again if the task needs it.)
```

如果正是技能这块体积让摘要做不到「明显变小」，checkpoint 会把它们全放下并写明数量。出现这两种
说明都算过；既没有技能也没有说明才算不过。

## 第 2 段 — 同一个技能只加载一次

同一个现场。同一个会话里再加载一次同一个技能 —— 明确点名。

对：工具结果只有一行 —— `Skill "…" is already loaded above. Its instructions are still in force.`
——正文在 `/tmp/model-requests.jsonl` 里不出现第二次：

```bash
grep -o '<skill_content name="tdd">' /tmp/model-requests.jsonl | wc -l   # 1
```

错：正文又整段来一次。本段也管跨入口：先用 `load-skill` 加载，再按路径读同一个 `SKILL.md`。第二
次读仍然返回那个块，因为 `read-file` 没有去重；两个块逐字节相同，而这个相同才是要害。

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
印。场景脚本没有跑过。第 1 到第 4 段**没有**在这里跑过：第 1、2 段需要一个会决定调工具的模型（这
台机器没有供应商 key），第 3 段需要浏览器和已登录的会话，第 4 段需要 macOS 和容器运行时。不要把
这一页当成通过记录：它是路线。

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
