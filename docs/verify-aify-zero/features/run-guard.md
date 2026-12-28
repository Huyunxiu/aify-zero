# Run Guard

Run Guard protects a Run with dead-loop detection, Equivalent Tokens budgets, and a step
safety fuse. A hard stop settles as `interrupted`, pauses the queue, and waits for Continue.

## Sub-features

- `Settings` → `General` has Main session budget, Automation budget, and Subagent budget.
  An empty field means unlimited. A value below 10k shows `aria-invalid` and hides Save.
- Bot settings → `Model & Prompt` has `Override global Run Guard`. It saves main, automation,
  and subagent budgets.
- The Automation overview has an `Equivalent Tokens budget` selector: `Inherit Bot / global`,
  `Unlimited`, or `Custom`. An invalid Custom value disables Create or Save.
- A stopped main Session shows the interrupted notice, a Continue bar, and a `Continue`
  button. Continue keeps the settled tool history, adds a new assistant turn linked to the
  interrupted turn, and creates no new user bubble.
- A stopped built-in Subagent writes a Completion Notice with the Run Guard reason and detail.
  The notice shows a localized label, the localized reason, and the child report. In zh-CN it
  shows no English kernel summary or detail.
- The first loop hit adds one hidden reminder to the last tool result. The System Prompt stays
  the same.

## How to get to it (user POV)

Open `Settings` → `General` and change a budget field. Empty means unlimited. Press Save after
a valid change. Open a Bot row → `Configure` → `Model & Prompt` to set a Bot override. Open
`Automations` → `New automation` to set an Automation budget.

To stop a run, send a message that crosses the budget or repeats one tool call. A budget field
uses thousands: `10` means 10,000 Equivalent Tokens. When the Run stops, read the notice and
press Continue. Switch the language to 中文 to check the localized notice and budget rows.

## Driving it with the guide helper

The helper starts four fresh stacks by itself (temp HOME/DB, fake provider, real API, Vite web,
Chromium). It writes evidence under `.e2e/verify/evidence/run-guard-<stamp>/` and keeps the
stack logs in `.e2e/runs/`.

```bash
vp exec tsx docs/verify-aify-zero/scripts/run-guard.ts
```

It runs 19 checks:

- Stack 1 uses the default scene. It checks the global, Bot, and Automation budget controls,
  invalid states, and the en-US and zh-CN labels.
- Stack 2 sets the global main budget to 10k. It sends a message that reports 11k, checks the
  interrupted state and Continue bar, continues, checks the parent chain and one user bubble,
  and reloads. It also sends one ordinary follow-up.
- Stack 3 sets the global subagent budget to 10k. It starts a built-in explore child that
  reports 11k, checks the persisted child and parent notices, and checks en-US and zh-CN
  display.
- Stack 4 uses four identical read-file tool calls. It checks the loop stop, Continue, and the
  hidden reminder: one `[Run Guard warning]` only in the last tool result on the fourth stream
  request, with a byte-identical system prompt.

Evidence includes `progress.log`, `results.json`, one screenshot per state, DOM snapshots, and
JSON API read-backs. The helper exits non-zero when a check fails.

This helper starts and stops its own stacks. It does not use `scene.ts` or the `drive.ts`
feature mode, so `current.json` is not needed.

## Gotchas

- A budget field uses thousands. `10` is 10,000 tokens. A value below 10 is invalid.
- The helper starts a new stack for each group. Do not share its stacks.
- The main and subagent budget checks need a fake-provider usage that reports more than 10k.
  The default scene cannot reach that.
- The loop check needs four repeated calls. The hidden reminder is in the model request, not in
  the visible UI. Read `readback-loop-provider.json`.
- A subagent notice contains the kernel reason in the persisted text. The UI hides it. Do not
  search the raw API text for the localized label.
- The helper does not prove Bot or Automation runtime budget enforcement, `step_fuse`, or a
  real API process restart. Use the related tests for those paths.
