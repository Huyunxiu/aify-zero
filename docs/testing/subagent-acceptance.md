# Subagent acceptance

Read this page when the delegation feature must be proved by a person. The automated
suites cover the parts: `subagent.e2e.ts` drives one delegation through the browser,
`subagent-approval.e2e.ts` drives a parked child in both themes, and the seams in
`packages/agent/tests` cover the factory, the notice, and the Supervisor. This page covers
what no automated case reaches: the two answers that `Stop` offers, the recovery path after
a restart, and the model's own behaviour.

Run it before you merge a change to delegation. Record the result in the issue that asked
for the change.

## Set up the scene

The scene answers in a fixed order. It does not read what you type, so send the messages in
the order this page gives.

**Terminal 1 — the fake provider:**

```bash
vp run fake:provider -- --scenario subagent-stop --port 4030
```

**Terminal 2 — the application:**

```bash
vp run dev
```

Open the login link that the application prints, add a provider whose base URL is
`http://127.0.0.1:4030/v1` (any key works, the fake provider does not check it), and add
the model it lists: `fake-fast`.

The scene starts over when you restart the fake provider. Do that between every pass below.

If the API restarted while a subagent was still running, its startup recovery opens a turn.
Wait for that turn to end before you restart the fake provider: the turn answers through the
same provider, spends the scene's rules, and the next request then reports `the scenario ran
out of rules`.

## Pass 1 — the chain, and the two answers of Stop

### 1. A delegation returns before the child does

Send this message:

> Start a subagent that finds the router

Right: a `Subagent` row appears; the turn ends with `Started AGENT-1. It will report when
it is done.`; the report is not on the page yet. The child waits 25 seconds before it
speaks, which is long enough for the next step.

### 2. Stop takes the child with it, and says nothing about it

While the child still runs, press `Stop`.

Right: the child's row turns `canceled`, and the parent's turn is canceled with it. Send
the next message. The transcript must not open with a notice about the stop: you asked for
it, and the report of a stop you asked for is noise.

### 3. Stop can leave the child running

Restart the fake provider, open a new session, and send the same message again. While the
child still runs, open the menu beside `Stop` and pick **Stop the reply, keep subagents
running**.

Right: the parent's turn ends; the child keeps working. It settles about 25 seconds later,
and **nothing happens on the screen** — the notice waits. Send any message: the notice
appears above the answer to it, so the parent reads the report before your new sentence.

### 4. A crash is reported to the parent

Restart the fake provider and open a new session. Send the same message, then kill the API
process in terminal 2 while the child still runs. Start it again.

Right: within a few seconds the session wakes by itself, a `Subagent finished` block appears
with the report, and a turn answers it. This is the recovery path: the child's run was
settled by the new process, and the notice carried the payload that let the session wake.

## Pass 2 — the prompt

Switch the session to a real provider and stop the fake one. Repeat one delegation, then
talk to the subagent by name.

Right:

- The model starts one subagent and ends its turn. It does not poll `list-agents` in the
  same turn.
- It repeats the name exactly, and it reaches the subagent with that name alone.
- When you ask it to message the subagent, its answer says whether the sentence applies
  now or at the next step boundary.
- When the notice arrives, the model uses the report it carries and does not call
  `list-agents` or `send-message` to fetch it again.

Write down what you saw in one sentence per point. Pass 2 cannot fail deterministically:
the model is what it tests.

## Pass 3 — a child that waits for approval

This pass needs an MCP server. Add one whose Tools carry no annotation and whose
`autoApprove` is off: the host asks before it runs one of them. Point the fake provider's
child rule at one of those Tools by name, for example `toolCall: { "name": "svc__remove" }`.

Do the whole pass twice: once in light mode and once in dark mode. The bar, its card, and its
controls must read in each.

`subagent-approval.e2e.ts` covers this flow with the fixture server. Run this pass anyway
when the change touches the bar or the Subagent View: the case proves the flow, and a
person proves the surface with a server that is not a fixture.

### 5. A parked child is answered from the conversation

Send a message that delegates that call.

Right, in this order:

- The parent's turn ends. The bar appears above the `Background Dock`. Its head names the
  child, and the card title asks about the Tool as `server · tool` (for example, "Allow this
  guard · destroy call?").
- The card is open. It shows `Allow once`, the `Always allow` rows, the deny field, and the
  Tool input as formatted JSON. No `Subagent finished` block appears yet: the child waits.
- The Subagent chip in the Dock carries a warning mark and, for a reader who cannot see it,
  the words "waiting for approval".
- The child's row says `Awaiting review`.
- An input that holds more than the limit arrives cut: the card shows the front of it, a
  sentence says that it was cut, and the rest never appears. A Tool whose argument carries a
  large body is the one to try.
- Open a child that waits on several calls at once: the bar shows one card and a pager
  ("1 of 2"). The Composer stays on the page. Press the pager arrows to move between calls.
  Press the up-arrow control (`Later`) to fold the bar to one line; the folded line shows the
  count and the down-arrow control (`Show`), which opens it again.
  `subagent-approval.e2e.ts` proves the cut; the pager and the fold are manual checks.

### 6. The bar and the Subagent View agree

Click the child's name in the bar's head. Right: the panel opens on the child's record, the
held step shows the same decision, and the record has no Composer and no fork action.

Press `Allow once` in the panel. Right: both surfaces lose that decision at once; the child
runs the Tool, reports, and the `Subagent finished` block appears in the conversation. In a
fresh scene, type in the deny field of the card in the bar and press Enter instead. Right: the
child reports the refusal.

A step that holds two calls shows two cards in the Subagent View. Answer one there: the other
card stays, and the child runs only after the second answer. In the bar, the same two calls
are one card at a time, with the pager.

## What each pass proves

| Pass | Proves                                                                      | Does not prove            |
| ---- | --------------------------------------------------------------------------- | ------------------------- |
| 1    | The wiring of the whole stack, both answers of `Stop`, and the restart path | Anything about the prompt |
| 2    | That the prompt makes the model delegate and stop                           | Anything about the code   |
| 3    | That a parked child is answerable from both surfaces, in both themes        | The model's own behaviour |
