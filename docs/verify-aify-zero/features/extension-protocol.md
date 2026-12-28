# Extension protocol

A plugin draws its own content through the Agent protocol. The browser and the server rebuild
that content from the same events, so a reply that streams and the same reply after a reload
read the same. A part that the plugin marks silent is recorded and drawn only when a view is
registered for it.

## Sub-features

- A visible extension part draws its fallback card when no view is registered for its
  `(pluginId, kind)`: the card shows `fallback.title`, `fallback.text`, and the plugin id. It
  draws no raw JSON and raises no error.
- A silent extension part draws nothing when no view is registered for its `(pluginId, kind)`.
  A registered view still draws it. A reply that holds only a hidden silent part draws no
  `Step Chain` header at all: the chain counts parts that a reader can see.
- A silent part still reaches the record: the turn holds one `extension` step with
  `pluginId: "builtin.title"`, `kind: "session-title"`, and one part with
  `visibility: "silent"`, `state: "done"`, and `data.title`.
- The built-in title extension is the first real producer. Its `extension.part.end` frame
  refreshes the session title in the header and the sidebar without a page reload.
- A granted approval echoes its scope on the record: `Approved · This session` in `en-US`,
  `已批准 · 当前会话` in `zh-CN`. The scope is stored as
  `part.approval.outcome.allowRuleScope`, so it also reads back after a reload.
- A runtime tool (an MCP tool) that fails at the protocol level draws a failed row: the row
  carries `data-status="failed"` and the record keeps `dynamic-tool` with
  `state: "output-available"` and `output.code: "error"`. The output text names the server and
  the tool.
- A title request that fails while the turn runs retracts its part and leaves no half step:
  no `extension` step reaches the log, the record holds no extension step, and the title
  stays `Untitled`.
- Extension frames travel on the session stream (`extension.part.upsert`,
  `extension.part.end`, `extension.part.retract`) and never enter the Session Event Log. The
  log keeps the settled step instead, through `step.settle`.
- Transient `{ "type": "extension" }` signals go to online subscribers only and are never
  persisted. The mounted plugin-hook extension produces them when a plugin hook fires.

## How to get to it (user POV)

The workbench reaches the cards without a network: `vp run storybook`, then
`Blocks/AssistantMessage → EveryStep`. The story draws one row per step view, so it holds the
fallback card, the failed rows, and the dynamic tool row together.

The running app reaches the same components through a reply. The silent title part has no row
of its own, so its proof is the record plus the title in the header. A granted approval lives
inside the tool's own body: open the `Step Chain`, then the tool row (`guard · destroy`).

An approval needs a tool that asks. The helper installs one MCP server whose tool carries no
annotation and does not auto-approve, so the approval path runs on a tool with a view.

## Driving it with the guide helper

Each case needs its own fake-provider script, and a recorded scene serves one script for its
whole life. The helper therefore starts one stack per case. It needs no `scene.ts` state.

```bash
vp exec tsx docs/verify-aify-zero/scripts/extension-protocol.ts
```

One case at a time, for a shorter pass:

```bash
vp exec tsx docs/verify-aify-zero/scripts/extension-protocol.ts --case plain
```

The cases are `plain`, `approval`, `failed-tool`, `title-failure`, and `wire`.

- `plain` (`scenes/extension-plain-title.json`): one text-only reply. The page must draw no
  `Step Chain` header and no step row; the title must change from `Untitled` to `Plain reply
title` while the page marker lives; the record must hold the silent step and part; the log
  must hold one settled extension step and no `session.title.*` event and no
  `extension.part.*` frame.
- `approval` (`scenes/extension-approval-scope.json`, plus `e2e/fixtures/approval-mcp.mjs`):
  press `Always allow 'guard · destroy' in this session`. The tool body must read
  `Approved · This session`; after the language changes to `zh-CN` and the page reloads, the
  same body must read `已批准 · 当前会话`; the record must hold
  `outcome.allowRuleScope: "session"`.
- `failed-tool` (`scenes/extension-failed-dynamic-tool.json`, plus
  `fixtures/failing-mcp.mjs`): the turn calls two tools of one server. `destroy` answers a
  JSON-RPC error and `echo` answers a result, so the page must draw one `failed` row and one
  `complete` row for the same part type. Both rows in one state is the failure this case
  catches; the record must hold `output.code: "error"` and `"ok"` on the two parts.
- `title-failure` (`scenes/extension-title-failure.json`): the title request answers `400`
  while the reply streams for three seconds. The turn must complete, the page must draw no
  chain and no row, the title must stay `Untitled`, and the log must hold no settled extension
  step. The two absence checks mean nothing unless the request really failed, so the helper
  copies the API line that logs the failure (`failed to generate session title … 400`) into
  `api.log` and asserts it is there.
- `wire` (`scenes/extension-plain-title.json`): a real oRPC subscriber opens
  `streamSessionEvents` for a session with no row, then the session starts. The subscriber
  must receive `step.start` (`stepType: "extension"`, `pluginId: "builtin.title"`),
  `extension.part.upsert`, `extension.part.end`, and `run.end`; the log must hold the settled
  step and no extension frame. The transient-frame check judges what the stream carried: no
  frame is `BLOCKED` (this plain scene triggers no plugin hook), and a frame is `FAIL` until
  the check learns to prove delivery and zero persistence together.

The workbench has its own helper, with the workbench running on port 6006:

```bash
vp exec tsx docs/verify-aify-zero/scripts/storybook-check.ts \
  --base http://localhost:6006
```

It checks the facts the fixture holds: the fallback card (`PR Review`, `1 finding in
auth.ts`, and `acme.pr-review` in the opened body); one `failed` row beside one `complete`
row in the same chain (`Grep` against `Read packages`); the chain header opening and closing;
and the toolbar switching the palette, which the page background must show. A row that shows
raw JSON, or a crash, is the failure this pass exists to catch.

The helper does not claim that a silent part draws nothing: the fixture holds no silent part.
`extension-protocol.ts` proves that fact in the running app instead.

## Evidence

The helper writes one directory per case under
`.e2e/verify/evidence/<stamp>/extension-protocol/`:

- one screenshot per named state (`01-plain-reply.png`, `01-approved-session-scope.png`,
  `02-approved-scope-zh.png`, `01-failed-dynamic-tool.png`, `01-title-failure.png`);
- `events.jsonl` for the cases that prove a persisted fact;
- `api.log` for the `title-failure` trigger;
- `frames.json` for the `wire` case;
- `turn-content.json` for the approval and the failed-tool cases;
- `summary.json` with every check and its status;
- `storybook-check.json` for the workbench, in the sibling `storybook/` directory.

Every proof must be able to fail:

- a drawn silent part, a `Step Chain` header on a plain reply, or a chain count above zero;
- a title that stays `Untitled` while the marker lives (the stream frame was lost), or a title
  that appears only after a reload;
- an approval row without the scope, or a scope that survives only in `en-US`;
- two MCP calls of one type in the same state, or a record without the two codes;
- a settled extension step after a failed title, or a streaming part in the record;
- a title failure that left no `400` line in `api.log`;
- an extension frame in `events.jsonl`, or a missing `extension.part.end` on the stream;
- a card that draws raw JSON, or a workbench that paints the same background in both modes.

## Gotchas

- A silent part draws nothing when it has no registered view. A missing card is not a bug:
  the record is the proof.
- The approval scope shows inside the tool body only. Open the chain first; a row that is
  still collapsed shows nothing.
- The helper starts its own stacks, so it takes about a minute per case and needs free ports.
  It keeps its run directories; stop nothing by process name.
- A title failure that lands after `run.end` leaves a `streaming` silent step in the record:
  the run gate drops the background cleanup writes. The UI is unaffected because the part is
  silent. The `title-failure` case fails the title while the reply still streams, which is the
  cleanup path this pass proves.
- The mounted plugin-hook extension calls `api.stream.signal` when a plugin hook fires. The
  `wire` case uses a plain scene with no hook, so it sees no transient frame and reports
  `BLOCKED`. A frame in that plain scene is still unexpected and fails.
- The fallback card proves the unregistered path only. A view that a plugin registers at
  runtime has no story and no live producer in this build.
