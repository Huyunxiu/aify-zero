# Subagent approvals

A `Subagent` that asks for a `Tool` decision stops and waits. This file covers the
`Subagent Approval Bar`, the same decision inside the `Subagent View`, and the write-back that
lets the child run continue.

## Sub-features

- The `Subagent Approval Bar` sits above the `Background Dock` while a decision is open. Its
  head names the `Subagent` (or its delegate Bot), and the card title names the real `Tool` as
  `server · tool`. The one `ApprovalCard` for that decision is open in the strip: four numbered
  rows, or two when the decision carries no rule suggestion. The scene's decision carries a
  suggestion, so both `Always allow` rows appear. One card shows at a time, and a pager names
  the others; `Later` folds the strip to one line.
- An `Always allow` answer writes an Allow Rule on the parent (This session, or This Project /
  This Bot) and the answered child part then reads `Approved · This session` (or
  `This Project` / `This Bot`). The label comes from `part.approval.outcome.allowRuleScope`, so
  it also reads back after a reload.
- The `Tool` input shows with the card, in the same place as the transcript card: the arguments
  that the `Tool` will receive. An input longer than 2,000 characters arrives cut, with a line
  that says so: one large argument must not travel whole in every activity event.
- The bar shows one decision at a time and pages through the rest. A Step can hold many calls,
  and the Composer must stay on the page.
- One answer clears both surfaces: the bar and the `Subagent View` read the same decision, and
  neither needs a reload.
- The `Background Dock` chip carries the wait in its accessible name
  (`1 subagent, waiting for approval`). The visible text is the count, and a triangle marks the
  wait.
- The answer goes into the child transcript as a `Tool` part that reads answered, and into a
  Session Action. The child resumes only when every approval of the step has an answer.
- A child that waits writes no `Completion Notice`. The notice comes when the run really ends,
  and it carries the child report.
- A built-in `Tool` outside the fast path asks under the default `Edit` policy, and
  `questionnaire` asks under every policy. An MCP `Tool` with no annotation asks when its
  server does not auto-approve. A tool with `destructiveHint: true` asks even on a server with
  `autoApprove` on.

## How to get to it (user POV)

The Default Bot must hold one MCP server before the session starts: a server named `guard`
whose `Tool` `destroy` carries no annotation. `e2e/fixtures/approval-mcp.mjs` is that server.

Create the project that points at the `projectDir` of `.e2e/verify/current.json`, start a
session in it, then send `Delegate a guarded task`.

Right: the parent answers `Started AGENT-1. It will ask before it acts.`, and the bar appears
above the dock with `AGENT-1` and `guard · destroy`. The card is open, with `Allow once`,
`Always allow 'guard · destroy' in this session`, `Always allow 'guard · destroy' in this
Project`, the deny field, and the payload `{ "id": "record-1" }`. No `Subagent finished` note
exists yet: the child waits, it does not report.

Press `Allow once`. The child runs the `Tool`, a `Subagent finished` note arrives with
`The record is destroyed.`, the bar leaves, and the parent answers
`AGENT-1 says the record is destroyed.` A reload keeps all three: the bar stays away, the dock
chip stops marking a wait, and the note stays.

Deny instead, in a new scene: type in the last row, and press Enter. The bar
leaves, the notice still arrives, and the child transcript holds an answered part with no
result. Enter on the empty row denies without guidance.

## Driving it with the scene

The bar needs the `subagent-approval` script, because the child must choose a `Tool` that asks:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario subagent-approval
vp exec tsx docs/verify-aify-zero/scripts/scene.ts link
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

The scene seeds no MCP server. Give the Default Bot one, with the `token` and `apiUrl` of
`.e2e/verify/current.json`:

```bash
curl -sS "$API/api/rpc/bot/update" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "json": { "botId": "default", "mcp": { "globalMode": "selected", "globalServerIds": [], "servers": [ { "id": "guard-mcp", "name": "guard", "enabled": true, "autoApprove": false, "exposure": "direct", "transport": { "type": "stdio", "command": "'"$(command -v node)"'", "args": ["'"$PWD"'/e2e/fixtures/approval-mcp.mjs"], "env": {} } } ] } } }'
```

Selectors:

- The bar: `getByRole("region", { name: "Subagent approvals" })`. Its text holds the delegate and
  the `Tool` (`guard · destroy`).
- The card: the rows sit in the bar at once: `getByRole("button", { name: "Allow once" })` and a
  name-aware `Always allow … in this session` row. The deny answer is the textbox named
  `No, tell the agent what to do`; Enter in it sends the denial. The payload shows with the
  card.
- The wait chip: `getByRole("button", { name: /waiting for approval/u })`.
- The notice: `getByRole("note", { name: "Subagent finished" })`.
- The second surface: the dock row opens the `Subagent View`, or `?subagent=<child id>` on the
  session. Its decision card draws the same `Tool` and actions.

Right for a full pass: the bar and the payload before the answer, no note while the child waits,
the note and the parent answer after the answer, and a reload that keeps both.
Then read the child transcript through `session/listSessionTurns`: the part is `dynamic-tool`
with `toolName: "guard__destroy"` and `pluginId: "mcp:guard"`; `"state":"output-available"`
with `"output":"destroyed record-1"` proves that the `Tool` ran.

The same path as a headless cases:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/subagent-approval.e2e.ts
```

It runs the flow twice and answers from each surface. A Tool input longer than the cut is its
own case on the scenario `subagent-approval-long-input`: the bar draws the front of that input
and says that it cut it, and the tail never reaches the page.

`drive.ts` maps no entry for this surface, so the headless case is the automated pass; use the
path above for a manual one.

## Gotchas

- The fake model answers `The record is destroyed.` after an approve and after a deny, so that
  sentence never proves a call. Only the `Tool` part tells them apart: `output-available` with
  the result text after an approve; `approval-responded` and no `output` key after a deny.
- An annotation ends the wait. A `Tool` with `readOnlyHint` is allowed without a question. A
  server with `autoApprove` still asks for a tool with `destructiveHint: true`. The fixture
  `Tool` carries no annotation on purpose; a "cleaner" fixture that adds one proves nothing.
- The scenario has two wildcard `Noted.` rules after the decision. A later send answers
  `Noted.`; it does not create a second approval. Use a new scene for another decision.
- The script parks on one `Tool` call. It does not prove two decisions of one step; the resume
  rule ("every approval answered") is covered by the agent tests only.
- The dock chip says the wait in words in its accessible name. The visible row shows the count
  and a triangle, so a pass that reads the text node alone sees only the count.
- `Deny` leaves the child alive: it continues and reports. A pass that expects a failed child
  reads the wrong state.
