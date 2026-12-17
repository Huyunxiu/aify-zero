# A session freezes its Memory Snapshot at the prompt tail

A session renders its **Memory Snapshot** (`PINNED.md` and `MEMORY.md` from `operator`, `bot`, and
active `project` scopes) at **System Prompt** priority `110`—after `This session` at `100`—and
freezes only that section in `session_memory_state` for consecutive Runs in the same session.
Earlier sections (`-20..100`, including the Approval Policy at `-5`) always render live so
mid-session configuration changes take effect at once.

## Considered Options

- **Snapshot once per Run (dropped ADR 0061).** Refreshing the prompt tail on every Run broke the
  provider prompt cache across the entire conversation history whenever a tool or another session
  updated memory between Runs.
- **Freeze the entire System Prompt.** Locking the whole prompt would prevent the Operator from
  switching Approval Policy, model, or effort mid-session.
- **Session-level freeze of priority 110 with idle TTL and free-ride refresh (chosen).** The
  frozen tail stays byte-identical across active Runs and refreshes only when the session has been
  idle past `60` minutes or when the upstream `prefix_digest` already changed (for example, after an
  Approval Policy change).

## Consequences

- Active multi-Run conversations keep full prefix-cache stability without blocking mid-session
  Approval Policy or model changes.
- `Side Sessions` and built-in `Subagents` reuse their parent session's frozen snapshot, whereas
  `Delegated Bots` and `Automation Sessions` read target scopes in read-only mode.
- Tool writes in a `Main Session` persist immediately for future sessions without invalidating the
  current session's cached prompt prefix.
- **Context Breakdown** reads the stored `snapshot_breakdown` so the `Memory` category displays
  per-scope (`operator`, `bot`, `project`) shares.
