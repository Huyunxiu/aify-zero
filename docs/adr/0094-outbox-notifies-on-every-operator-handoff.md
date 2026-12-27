# Outbox notifies on every Operator handoff

ADR-0019 limited **Outbox** records to `done` turns with non-empty text, leaving `wait_review`
and failures silent. With long-running background sessions, **Automations**, and **Run Guard**
interruptions, a session often stops midway while the **Operator** is away from the window.

This decision supersedes only the production condition of ADR-0019. Delivery over `/api/ws`,
desktop receipts, the two-second visibility window, and expiration rules in ADR-0019 stay
unchanged.

## Rules

A non-subagent **Run** writes one **Outbox Item** whenever control returns to the Operator:

- `done` with non-empty assistant text
- `wait_review` (pending tool approval or questionnaire)
- `interrupted` (stopped by **Run Guard** for a loop, budget limit, or safety fuse)
- `error` (unexpected failure that stopped background work)

A Run still writes no Outbox Item when it settles as silent `done` (no spoken text), when the
Operator cancels it (`aborted`), or when it is a **Subagent** (which reports to its parent
session instead).

## Considered Options

- **Keep Outbox `done`-only and add a separate notification path for `interrupted`.** Splits
  attention rules across multiple channels and leaves `wait_review` and background `error`
  unhandled.
- **Notify on `aborted` too.** The Operator triggered the stop and already knows.

## Consequences

- Every background state that needs the Operator uses one delivery path, one receipt model, and
  one visibility check (ADR-0020).
- Desktop notifications carry the handoff kind so the Operator can tell a finished reply apart
  from an approval request, a guard interruption, or a failure.
