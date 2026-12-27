# Run Guard replaces fixed step caps

A complex Run can execute hundreds of steps. A low fixed step cap (such as 40 steps) breaks
productive work without catching fast loops. Instead, the turn loop uses a **Run Guard** that
combines deterministic loop detection, an **Equivalent Tokens** budget, and a high safety fuse
(~500 steps).

## Rules

- **Loop detection (two-stage)**: watches a sliding window of recent tool calls for four
  high-signal patterns only: (1) the same tool and normalized input repeated three times in a
  row, (2) the same tool returning the same error signature three times in a row,
  (3) `A -> B -> A -> B` ping-pong with no state change, and (4) five consecutive steps where
  every tool call fails. The first match injects one hidden nudge through tool-result context;
  a repeat trips the hard stop.
- **Equivalent Tokens budget**: sums
  `uncachedInput * 1 + cacheRead * 0.1 + cacheWrite * 1.25 + output * 4` per Run (falling back
  to `input * 1 + output * 4` when cache details are absent). Defaults are strict on unattended
  **Automations** (300k) and **Subagents** (200k), and lenient or disabled on main sessions,
  with global, Bot, and Automation overrides.
- **Terminal state and handoff**: a hard guard stop settles the turn with status `interrupted`
  (carrying reason `loop`, `budget`, or `step_fuse`) and pauses the Runner queue without switching
  models. When the **Operator** clicks Continue, the next Run receives a fresh budget top-up or a
  reset loop counter. A Subagent that hits a guard stop settles immediately and reports the block
  to its parent through its **Completion Notice**.
- **Kernel boundary**: the kernel ships a safe default Run Guard in the turn loop so no session
  runs unguarded, while `Capabilities.runGuard` lets an internal **Extension** replace the policy
  without changing the loop. It is not an external **Plugin**.

## Considered Options

- **Keep a fixed 40-step cap.** Cuts off valid multi-file edits and deep research while still
  allowing expensive tight loops.
- **Detect "stagnation" as 15 steps without file edits.** Causes false positives on read-heavy
  investigation and architecture review.
- **Measure budgets in US dollars.** Models in this app include proxies, local servers, and
  subscriptions with no reliable price table.
- **Ship Run Guard as an external Plugin.** Plugin hooks run as short-lived sandbox subprocesses
  and cannot inspect `LanguageModelUsage` or stop `TurnRunner` as `interrupted`.

## Consequences

- `AgentTurnStatus` adds `interrupted` alongside `streaming`, `done`, `wait_review`, `aborted`,
  and `error`, and `PauseReason` adds guard interruption so queued inbox items wait for the
  Operator.
- Long cache-heavy Runs continue smoothly as long as tool calls make varied progress.
