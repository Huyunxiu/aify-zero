# Skill lifetime acceptance

Read this page when the skill pipeline changes: how a `SKILL.md` is read, what `load-skill` and
`read-file` put in the conversation, or what survives a compaction. The automated suites cover
the parts, one seam at a time: `packages/agent/tests/skill-manager.test.ts` for the scan,
`packages/agent/tests/tools/skill-parity.test.ts` for the two readers,
`packages/agent/tests/compaction/retained-skills.test.ts` for what a checkpoint carries. This
page covers what no automated case reaches: a real model that decides to load a skill, a real
compaction inside a running session, the Bot settings screen, and a container backend.

Run it before you merge such a change. Record the result in the issue that asked for it.

## Set up the scene

Use the scene helper that [`docs/verify-aify-zero.md`](../verify-aify-zero.md) owns. It starts a
temporary `HOME`, a database, a project, one fake provider, the API, and the web app, and prints
`[verify] ready` when the instance is worth driving:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

Open the `[verify] login=` link it prints.

Passes 1 and 2 need a model that decides to call `load-skill`, and no scene in
`packages/agent/scenarios/` asks for one. Until one does, run those passes with a real provider
and the manual scene below; a scene file under the verify guide's `scenes/` folder is the follow-up that removes the key, and
`scenes/skill-lifetime.json` is the name it should take.

**Manual scene, for passes 1 and 2.** Terminal 1:

```bash
AIFY_DATA_DIR="$PWD/.data" AIFY_API_PORT=18099 AIFY_WEB_PORT=3101 vp run dev
```

Keep `AIFY_DATA_DIR` inside the repository. The default is `~/.aify-zero`, and a sandboxed shell
cannot create a directory there. If those ports are taken, pick others and use them below.

Terminal 2, in front of the provider, so the model request can be read back. Replace `<upstream>`
with the provider port — `4030` for the fake provider:

```bash
node -e 'const http=require("http"),fs=require("fs");http.createServer((req,res)=>{let b="";req.on("data",c=>{b+=c});req.on("end",()=>{fs.appendFileSync("/tmp/model-requests.jsonl",b+"\n");const up=http.request({host:"127.0.0.1",port:<upstream>,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});up.end(b)})}).listen(4041)'
```

Point the provider's base URL at `http://127.0.0.1:4041/v1`. Every request the API sends to the
model is appended as one JSON line.

## Doctor — the instance is worth driving

For the scene helper:

```bash
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

For the manual scene:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18099/api/bots   # 401
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3101/           # 200
grep -c 'listening on' /tmp/dev.log                                       # 1
```

`401` is the right answer for the API: the process is up and it wants a session. Open the
sign-in link the API prints (`[auth] sign in: …?ticket=…`) in the browser. A `200` from the web
port with no API is not ready: that is Vite serving a page that cannot load a session.

## Pass 1 — a loaded skill survives one compaction

This pass needs a real provider. Load a skill that has a body worth keeping: mention one in the
composer, or ask for it by name. Confirm the reply shows a `load-skill` step.

Send `/compact` (or `[@compact](command://compact)`).

Ask a question whose answer is a step from that skill's body.

Right: the model follows the skill, and `/tmp/model-requests.jsonl` holds the request after the
compaction. Search it:

```bash
grep -c '<retained-skills>' /tmp/model-requests.jsonl   # 1 or more
grep -c 'Skill directory:' /tmp/model-requests.jsonl    # 1 or more
```

Wrong: the request carries `<compacted-summary>` and no `<retained-skills>`. The model then
answers from the summary alone: it remembers what happened and not what to do. This is the
failure the pass exists to catch, and it is silent — no error, no empty answer.

A session that loads more than four skills keeps the last four and says so:

```
(2 more skills were loaded earlier and are not repeated here. Load one again if the task needs it.)
```

If the skill payload is what stops the summary from being materially smaller, the checkpoint drops
them all and states the count. Either line is a pass; a checkpoint with no skill and no line is a
fail.

## Pass 2 — the same skill loads once

Same scene as pass 1. In the same session, load the same skill again — name it explicitly.

Right: the tool result is one line, `Skill "…" is already loaded above. Its instructions are still
in force.`, and the body does not appear twice in `/tmp/model-requests.jsonl`:

```bash
grep -o '<skill_content name="tdd">' /tmp/model-requests.jsonl | wc -l   # 1
```

Wrong: the whole body arrives a second time. The pass also covers the cross-path case: load a
skill with `load-skill`, then ask for the same `SKILL.md` path by reading it. The second read
still returns the block, because `read-file` has no dedup; the two blocks are byte-identical, and
that equality is the point.

## Pass 3 — the Bot screen names a broken skill

Seed a skill with no description:

```bash
mkdir -p "$AIFY_DATA_DIR/bots/default/skills/plain"
printf '# Just a body\n' > "$AIFY_DATA_DIR/bots/default/skills/plain/SKILL.md"
```

Restart the API, open the Bot settings screen, and open **Skills**.

Right: the section title carries `1 problem`, and the `plain` row carries the sentence for a
missing description. The same row is absent from the model's catalogue: ask the model what skills
it has, and it does not name `plain`. Name it explicitly and it still loads.

Wrong: the count is `0`, or the row is missing from the screen, or `plain` appears in the
catalogue the model reads.

## Pass 4 — a container backend reads the script beside a global skill

macOS only, with the container runtime installed. Pick a global skill that ships a script, such
as `modern-web-guidance` under `~/.agents/skills`.

Set the Bot's sandbox adapter to `apple-container` and restart the API. Start a session, load the
skill, and ask the model to run one of its scripts.

Right: the script runs. Wrong: the tool reports `SandboxPathDeniedError`, with the skill directory
outside the mounts. The scan reads `SKILL.md` with `node:fs` and the sandbox does not see that
read, so the body arrives and the script beside it does not: the body alone looks like a pass.

`skillReadOnlyDirs()` is what puts `~/.aify-studio/skills`, `~/.agents/skills`, and
`~/.claude/skills` in the read-only mounts, next to the Bot's own skills directory.

## Automated twins

| Pass | Automated case that covers the same seam                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------ |
| 1    | `packages/agent/tests/compaction/compact.test.ts` — a checkpoint carries the block; a heavy history still compacts |
| 2    | `packages/agent/tests/tools/load-skill.test.ts` — already loaded; `skill-parity.test.ts` — two readers, one block  |
| 3    | none at the route; `skill-manager.test.ts` covers the diagnostic, `bot-skills-section.tsx` renders it              |
| 4    | `packages/sandbox/tests/apple-container.test.ts` — reads outside the mounts are denied                             |

## Status when this page was written

The manual scene was started on Linux with the commands above and the Doctor checks were run: API
`401` on `/api/bots`, web `200`, sign-in link printed. The scene helper was not run. Passes 1
through 4 were **not** executed here: passes 1 and 2 need a model that decides to call a tool (no
provider key on this machine), pass 3 needs a browser and a signed-in session, and pass 4 needs
macOS and a container runtime. Do not read this page as a passing record: it is a route.

## Record the result

Write the pass or fail of each pass in the issue. For a fail, attach the model request from
`/tmp/model-requests.jsonl` and the observation that is wrong.

## Cleanup

Stop the two terminals with `Ctrl-C`. If a process survived, find the process that holds the port
and stop that one:

```bash
ss -ltnp | grep -E ':18099|:3101|:4030|:4041'
kill <pid>
```

Remove `"$PWD/.data"`, the seeded `plain` skill, and `/tmp/model-requests.jsonl` only after the
issue has the evidence it needs.
