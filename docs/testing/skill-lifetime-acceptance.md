# Skill lifetime acceptance

Read this page when the skill pipeline changes: how a `SKILL.md` is read, what `load-skill` and
`read-file` put in the conversation, or what survives a compaction. The automated suites cover
the parts, one seam at a time: `packages/agent/tests/skill/skill-manager.test.ts` for the scan,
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

Passes 1 and 2 run on `scenes/skill-lifetime.json` under the verify guide: the fake model loads
`tdd`, answers, then loads `tdd` again, and answers the summary request that `/compact` sends. Name
it with `--scenario docs/verify-aify-zero/scenes/skill-lifetime.json`. The scene has seven rules, so it
supports one pass sequence; the seventh request reports `the scenario ran out of rules`, which is the
signal to start a fresh scene.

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

Seed a skill the fake model asks for, into the Bot's own skills folder. Every session scans that
folder, and the scene's project is a git repository rather than a Project row, so a skill seeded
under the project is never found:

```bash
DATA=$(node -p 'require("./.e2e/verify/current.json").dataDir')
mkdir -p "$DATA/bots/default/skills/tdd"
{
  printf -- '---\nname: tdd\ndescription: Red, green, repeat.\n---\n# TDD\n\n'
  for step in $(seq 1 40); do printf 'Step %s: write the test before the code.\n\n' "$step"; done
} > "$DATA/bots/default/skills/tdd/SKILL.md"
```

Before the session, give the fake model a context window and take automatic compaction out of the
way. A manual compaction only runs when the history is over the pressure threshold, and the default
automatic compaction fires as soon as it is, which leaves `/compact` nothing to do.

- Settings → Providers → the fake provider → `fake-fast` → **context window** `20`. The field is in
  **kilotokens**: `20` means 20,000 tokens, and `20000` would mean twenty million and never fire. A
  window at or below the 16,384-token reserve leaves no room and disables compaction.
- Bot settings → Compaction → **automatic compaction off**, **keep recent tokens** `4000`.

Then, in the session:

1. Send two long messages, a few thousand words each, so the history passes the ~3,600-token
   threshold. The scene answers each with `Understood.`
2. Send `load the skill tdd`. Right: the step chain holds a `load-skill` step whose result is the
   whole body, with a `Skill directory:` line and no `<skill_resources>` block — this skill is one file.
3. Pick `/compact` from the `/` command menu in the composer — the command is a menu item, not
   text to type. Right: a compaction step appears, and the answer that follows is the summary.

   The scene has one rule per step, keyed on the text it expects, so extra filler messages are
   answered rather than eating the rule the next step needs.

4. Send `load the skill tdd again`.

Right: the second `load-skill` result is one line,
`Skill "tdd" is already loaded above. Its instructions are still in force.`

That line is the proof of the compaction, not just of the dedup. The check reads the conversation,
and after a compaction the conversation holds the block only inside `<retained-skills>` in the
checkpoint. A full body at step 3 means the checkpoint dropped the skill.

Wrong: the whole body arrives again. The model then works from the summary alone: it remembers the
steps and not the rules, and nothing says so.

## Pass 2 — the same skill loads once

Step 3 of pass 1 is the first half: the same skill loads once, and the second result is a line.

The second half is the cross-tool case, and it needs a model that follows a path, so it runs on the
manual scene with a real provider. Ask the model to read the file at the absolute path that the
`load-skill` result printed on its `Skill directory:` line.

Right: the step shows a `read-file` result, and its block is byte-identical to the one the
`load-skill` step produced: same opening tag, same body, same `Skill directory:` line. `read-file`
has no dedup, so the body does arrive a second time; the point is that both readers give one shape.

The shipped `skill-lifetime` scene has no `read-file` rule, so this half cannot run on it: a scene
path cannot name an absolute path that differs on every machine.

Wrong: the two blocks differ in the body's leading or trailing blank lines, or the `read-file` block
carries the front matter and numbered lines. That is the drift
`packages/agent/tests/tools/skill-parity.test.ts` exists to catch.

To count the bodies directly, run the manual scene below with the logging proxy and check that only
one full block appears:

```bash
grep -o '<skill_content name="tdd">' /tmp/model-requests.jsonl | wc -l   # 1
```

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
`401` on `/api/bots`, web `200`, sign-in link printed. The scene helper was not run, and the
`skill-lifetime` scene was checked against the fake provider on its own: rules 1 to 6 returned the
title, the first `load-skill` call, an answer, the summary, the second `load-skill` call, and an
answer, in that order. Passes 1 through 4 were **not** driven in the app: passes 1 and 2 need a
browser to send the messages, pass 3 needs a signed-in session, and pass 4 needs macOS and a
container runtime. Do not read this page as a passing record: it is a route.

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
