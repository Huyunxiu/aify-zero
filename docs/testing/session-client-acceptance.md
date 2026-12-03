# Session client acceptance

Read this page when the session client, the transport seam, or the event stream changes.
The automated suites cover the parts: `packages/ui/tests/session-client.test.ts` drives the
state machine, and `session-reconnect.e2e.ts` drops a socket and checks that the next
stream carries the cursor. This page covers what no automated case reaches: the default
state of the panel, the request shape of a draft, the queue after `Stop`, the read-only
subagent view, and two approvals in one step.

Run it before you merge such a change. Record the result in the issue that asked for the
change.

## Set up the scene

**Terminal 1 — the application:**

```bash
AIFY_DATA_DIR="$PWD/.data" vp run dev
```

`vp run dev` starts the API and the web app. `vp dev` on its own starts only Vite: the page
loads, but no API answers it.

Keep `AIFY_DATA_DIR` inside the repository. The default is `~/.aify-zero`, and a sandboxed
shell cannot create a directory there: every run then fails with `EPERM`, and the page
shows a session that never starts. If another process holds the default ports, set
`AIFY_API_PORT` and `AIFY_WEB_PORT`.

**Terminal 2 — the fake provider, when you have no key:**

```bash
vp run fake:provider -- --scenario slow-stream --port 4030
```

Add a provider whose base URL is `http://127.0.0.1:4030/v1` (any key works) and the model
`fake-fast`. Passes 1 and 2 work this way. Passes 3, 4, and 5 need a real model: a
subagent call and a tool call are model decisions the fake provider cannot make.

Open the sign-in link that the application prints.

## Pass 1 — a dropped stream comes back at the cursor

Send a message that streams for a while. While the answer arrives, cut the network: turn
Wi-Fi off for two seconds and on again.

Right: the answer continues to its end, no paragraph appears twice, and the page does not
sit on `Working` for ever.

In the Network panel, `streamSessionEvents` appears a second time. Its body carries the
cursor:

```json
{ "json": { "sessionId": "…", "since": "f180ffd7-…:28" } }
```

The cursor is an epoch and a sequence, joined by a colon. A second request without it is the
failure this pass exists to catch: the stream then starts at the first event, and the
answer repeats.

Do not use the DevTools `Offline` switch here. It applies to new requests and leaves an
open response alone, so nothing drops and no reconnect happens. That is also why the
automated case uses a TCP proxy in place of the switch.

## Pass 2 — an old session opens quietly

Open one old session. Open a second one. Come back to the first. Then reload the page.

Right, for each of the four opens:

- the right panel stays collapsed; the conversation keeps the full width;
- the words `Start a session` never appear, not even for a frame;
- `listSessionTranscript` finishes before `streamSessionEvents` starts and before
  `listInboxItems` starts;
- `listInboxItems` is requested once.

The welcome text is a hard-coded English string. A sampler that reads it every 25 ms is
enough to catch a flash; the eye misses one frame.

## Pass 3 — a draft sends, queues, stops, and resumes

Open `/sessions` with no session in the address.

Right: `listSessionTranscript` is not requested. The page waits for the first message.

Send a message. Right: it appears in the record at once, and the session appears in the
sidebar.

While the answer streams, send a second message with `Queue` selected. Right: it waits as
`1 pending`, and it does not join the running turn.

Press `Stop`. Right: the run stops, and the pending row stays.

Press `Send now`. Right: the queued message becomes a turn, the run starts again, and it
answers.

## Pass 4 — the subagent view is read-only

Ask the session to open a subagent. Click the `Subagent` row.

Right: the address gains `&subagent=<id>`. The panel draws that record and updates while
the child works. The panel holds no composer: the only composer on the page belongs to the
parent.

In the Network panel, `listInboxItems` names the parent's `sessionId`. It never names the
child's. The child has no inbox to read.

## Pass 5 — two approvals in one step

This pass needs a tool that asks, and the application has almost none left: the approval
policy no longer asks before a change, and the one built-in asking tool, `questionnaire`,
forbids a parallel call in its own description. A tool from an MCP server does ask when
`autoApprove` is off and the tool carries no annotation.

Add a stdio MCP server with two tools, set `autoApprove` to false, and restart the API. Then
ask the model for both calls in one step.

Right: the turn header says `2 tools · 2 awaiting approval`, with one card per tool.

Answer the first card.

Right: that card leaves the waiting state at once, the header counts `1 awaiting approval`,
and the page does not sit on `Working` or show a stop button. The run is waiting, not
sending.

Answer the second card. Right: the turn resumes, and the answer cites both tool results.

## Pass 6 — IM transcript collapse, surfacing, and pagination

1. Send a plain-text question that uses no tools.
   Right: the reply has no `Step Chain` header (`Working` / `Worked for …`); only the answer and its action buttons render.
2. Start a task that runs tools and spawns a subagent.
   Right: while running, the `Step Chain` stays collapsed and shows `Working`, the elapsed time on the left, and the active step summary; once finished, the header shows only `Worked for <duration>` without tool counts, and started subagent cards surface between the chain header and the reply area.
3. Expand the `Step Chain`.
   Right: `listTurnSteps` loads the step history, the surfaced subagent card hides so the subagent renders once in step order, and `Load earlier steps` loads older steps when more than one page exists.
4. Open a session with more than 50 turns.
   Right: `Load earlier messages` sits at the top of the transcript, prepends older turns without losing scroll position, and appends those questions to the `Session Outline`.

## Record the result

Write the pass or fail of each pass in the issue. Attach the request body of the second
`streamSessionEvents` for pass 1: it is the one piece of evidence a reader cannot rebuild
from the page.
