# The auto approval policy uses a stripped-context judge with a circuit breaker

A session can select `auto` as its fourth Approval Policy tier (`readonly < edit < auto < unrestricted`) across Sessions, Bots, Automations, and Subagents. Keeping the static policy table pure (extending ADR 0024), `auto` first evaluates a deterministic fast path (`read`, Memory Tools, session coordination tools, `readOnlyHint` MCP tools, workspace-contained `write-file`/`edit-file` excluding `.git`, and matching Allow Rules) and sends remaining non-`interact` calls (`bash`/`powershell`, `delete-file`, outside-workspace or `.git` writes, `web-fetch`, Bot/Automation mutations, and non-readOnly MCP tools) to an async **Approval Judge**.

The Approval Judge uses an optional global model setting and falls back to the session's active model when unset. To resist indirect prompt injection and keep provider prefix caches intact (ADR 0029), the judge receives a fixed static system prompt, an append-only sanitized history (Operator turns and prior tool call names and inputs, with raw tool outputs stripped), workspace/sandbox facts, and the pending call at the end; dynamic Allow Rules and denial counts never enter the main session's System Prompt, and `ApprovalPolicyExtension` still injects a section only for `readonly`.

A judge refusal returns `output-denied` with the judge's sentence (ADR 0025) so the Assistant can pick a safer alternative without interrupting the Operator. Three consecutive refusals or six total refusals in one turn, or any judge transport, timeout, or parse failure, fails closed to `wait_review` with the reason shown on the approval card. Judge token spend is recorded in the Session Event Log and excluded from `Turn Usage`. A failed audit append never changes the verdict (ADR 0066).

## Considered Options

- **Feeding raw tool outputs to the judge**: rejected because fetched web pages or untrusted files could inject instructions into the judge prompt.
- **Asking the Operator on every judge flag without refusal-first self-correction**: rejected because it interrupts unattended work when the Assistant can correct itself after one explanation.
- **Failing open when the judge errors or times out**: rejected because a network outage must not grant unrestricted execution.
- **Free-text custom judge instructions in v1**: deferred; structured Allow Rules cover deterministic exceptions with zero token cost.

## Consequences

- Switching among `edit`, `auto`, and `unrestricted` or adding Allow Rules causes zero main-session prefix-cache misses.
- Consecutive judge calls in one session share an append-only prefix for implicit provider prefix caching.
- Automations under `auto` park in `wait_review` on circuit breaker or judge failure; Automation list and folder views must surface `wait_review` state.
