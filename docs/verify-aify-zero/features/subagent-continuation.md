# Subagent continuation

A subagent outlives the turn that started it. This file covers the run that a queued
sentence opens after the child's first run ends, and the configuration that run assembles.

## Sub-features

- A sentence can wait for a running subagent as a queued Inbox Item. A running turn leaves a
  run-boundary row alone, so the row waits for the next run.
- When a child's run ends and an item still waits, one more run opens for that child.
- That run assembles the parent session again from its latest payload. The model is the
  parent's latest, not the one the child's first run held.
- The child keeps its own Approval Policy and its own subagent type across that rebuild.
- The child keeps its own tool list. It is the list its first run declared, not the parent's
  and not an empty one.

## How to get to it (user POV)

The scene answers in a fixed order and does not read what you type. Send the messages in the
order below.

1. Send `Start a subagent that reads the notes`.

   Right: the parent answers `Started AGENT-1. It will report when it is done.` while the
   child still works. A `Subagent` card shows under the collapsed chain. The child waits 25
   seconds before it speaks.

2. Queue one sentence for the child. The browser has no composer for a subagent, so this
   step uses the route the composer's Queue mode writes. Read the two ids, then write the
   row:

   ```bash
   API=$(jq -r '.apiUrl' .e2e/verify/current.json)
   TOKEN=$(jq -r '.token' .e2e/verify/current.json)
   PARENT=$(curl -s -X POST "$API/api/rpc/session/listSessions" \
     -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     -d '{"json":{"direction":"desc"}}' | jq -r '.json.sessions[0].id')
   CHILD=$(curl -s -X POST "$API/api/rpc/session/listSessionTranscript" \
     -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     -d "{\"json\":{\"sessionId\":\"$PARENT\",\"limit\":20}}" \
     | jq -r '.json.subagentStatuses | keys[0]')
   curl -s -X POST "$API/api/rpc/session/enqueueInboxItem" \
     -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
     -d "{\"json\":{\"sessionId\":\"$CHILD\",\"dedupeKey\":\"manual-continuation\",\"mode\":\"followup\",\"model\":{\"providerId\":\"fake\",\"modelId\":\"fake-fast\"},\"turn\":{\"id\":\"manual-continuation\",\"type\":\"user\",\"createdAt\":0,\"status\":\"done\",\"content\":[{\"id\":\"manual-continuation-step\",\"type\":\"user\",\"createdAt\":0,\"status\":\"done\",\"content\":[{\"type\":\"text\",\"text\":\"Now report the second line.\",\"createdAt\":0}]}]}}}"
   ```

   Right: the row waits. The running turn does not take it.

3. Press the posture button (`Edit`) and choose `Read-only`.

   Right: the button reads `Read-only`. The child's own row keeps `edit`: it copied the
   parent's posture at creation and never takes a later one.

4. Pick `fake-deep` in the model picker, then send
   `One more question while the subagent works`.

   Right: `Answered on the second model.` The parent session now holds `fake-deep` as the
   payload it last ran with.

5. Wait for the child's first run to end.

   Right: about 25 seconds after step 1 the child answers `The notes hold two lines.`, then
   one more run opens for it and answers `The second line says: second line.` Two
   `Subagent finished` notices arrive. The parent answers each with `Noted.`

The two answers the child gives are in its own transcript, not in the parent's. Read them at
`/sessions/<parent id>?subagent=<child id>`, or from `session/listSessionTurns`.

## Driving it with the scene

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent-continuation
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature subagent-continuation
```

The driver does the five steps and checks the persisted facts through the API. Every line
starts with `+<seconds>s`, so the log reads as a timeline. It names each fact:

- `[drive] scene=<run dir>` — where the logs, the database, and the request bodies of this
  pass are.
- `session <parent id>` and `subagent <child id> is running while the parent run is done` —
  the parent's turn settled first, its `assistant-message` reads `done`, and the child's row
  still reads `running`.
- `queued the sentence for <child id> at the run boundary` — the row the API returned
  was a `run-boundary` row, so it waited.
- `the session posture is now readonly` — the parent's posture moved; the child's did not.
- `the session ran one turn on fake-deep` — the session's latest payload moved.
- `the child holds the queued sentence as a turn of its own` — the child read that row.
- `child run 1: model=fake-fast policy=edit` and
  `child run 2: model=fake-deep policy=edit` — the rebuild took the parent's model and the
  child's policy.
- `the continuation read the queued sentence: The second line says: second line.` — the
  second run answered it.
- `the continuation kept the child's subagent type and prompt` — the prompt digest is the one
  the first run sent, and it carries `You are the exploration subagent.`
- `continuation tools: <names>` and `the continuation kept the child's own <n> tools` — the
  declared tool list is the first run's list, it holds `read-file`, and it holds none of the
  tools `FORBIDDEN_SUBAGENT_TOOLS` bars a child from calling.
- `the parent answered 2 settlements, each in a turn of its own` — the driver finds the two
  notice turns and the two reply turns, and requires them to alternate. A step count would
  also pass a retry inside one turn, so it counts turns.

- `the continuation used the parent's latest model (fake-deep)` and
  `the child kept its frozen edit policy while the session moved to readonly` — the two
  request facts of the second run, read from the step that `session/listSessionTurns`
  returns. The headless case reads the same model from the provider request body instead.

A pass ends with `PASS subagent-continuation`. Screenshots go to
`.e2e/verify/evidence/<stamp>/`.

The request bodies behind those digests are on disk, under
`.e2e/runs/<stamp>/data/sessions/<parent id>/requests/<sha256>`:

- `request.prompt.sha256` names the system prompt of the step;
- `request.tools.sha256` names the tool list, one entry per tool with its schema.

The same path as a headless case:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent-continuation.e2e.ts
```

## Gotchas

- The scene delegates with `explore`, not `general`. `general` is the fallback a lost type
  falls back to (`supervisor.ts`, `definitionOf`), so a rebuild that dropped the type would
  write the same prompt and keep the same tools, and the check could not fail. With
  `explore`, both digests change the moment the type is lost.
- `send-message` from the parent's own turn is **not** this path. A running child takes that
  sentence at its next step boundary and runs one more step **inside the same run**, so it
  keeps the run's model and policy. Only a queued row, which no running turn claims, waits for
  the next run. A pass that sends the sentence from the parent's turn proves the step
  boundary, not the continuation.
- The model on the queued row is not what the continuation resolves. The row can name any
  model; the run uses the parent session's latest payload. A row that named `fake-fast` and a
  run that reports `fake-deep` is the proof, and the driver queues with `fake-fast` for
  exactly that reason.
- The child's first answer waits 25 seconds. That is the window the pass needs to move the
  model, move the posture, and queue the sentence. A pass that reaches the child after it
  settles fails with `the subagent is <status>, not running`.
- A `search-tools` catalog needs an MCP server: only MCP tools are deferred, and the catalog
  lists deferred tools. The scene has no MCP server, so its catalog is empty in both runs.
  This file proves the declared tool list, not a search result.
- Two notices arrive, one per child run. A pass that expects one notice ends early.
- This scene needs a quiet machine. The child's 25-second window is wall clock, so a pass that
  shares the box with heavy work stretches it and can reach the child after it settled. Do not
  run `vp test` beside a browser pass; the failure names `the subagent is <status>, not running`.
