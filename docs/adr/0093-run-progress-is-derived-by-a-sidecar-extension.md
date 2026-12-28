# Run Progress is derived by a sidecar extension

Asking the main model to maintain a manual checklist tool creates two persistent failure modes:
the model forgets to tick items during heavy work, and bouncing the model after its final reply
to fix stale boxes wastes an expensive step and duplicates text on screen. Instead, **Run
Progress** is derived by a built-in sidecar **Extension** (parallel to `TitleExtension`), and
the kernel ships no manual checklist tool in this phase.

## Rules

- **Skip short runs**: the sidecar does not invoke a model for short turns (fewer than 4 steps).
- **Throttled skeleton input**: on longer runs, the sidecar updates every 4 to 5 steps (or every
  15 seconds) and once at turn settlement. It reads only the prior progress snapshot, the user
  goal, and compact tool-action skeletons, never full conversation text or raw tool outputs.
- **Zero-token fallback**: when no lightweight model is configured or the sidecar call fails,
  the extension falls back to deterministic local rule extraction from tool names and targets.
- **Extension lifecycle**: runs inside the process using `Capabilities.tasks`,
  `Capabilities.model`, and `api.stream.signal` to drive a collapsible progress bar in the
  **Background Dock**. It never edits the **System Prompt** (preserving ADR-0029 prefix cache)
  and never enters model history.

## Considered Options

- **Give the main model an `update-checklist` tool with periodic nudges and an exit gate.**
  Couples human progress visibility to model compliance, adds prompt noise, and forces awkward
  post-answer bounces when items stay unchecked.
- **Implement Run Progress as a Built-in Plugin.** Plugins cannot read in-process transcripts or
  call `Capabilities.model`, and their UI renders inside an isolated iframe rather than the
  native Background Dock.

## Consequences

- Progress always settles cleanly when a Run ends without extra main-model latency or cost.
- If a future workflow requires strict model-enforced planning and verification criteria, it can
  still be added independently as an opt-in Extension or Plugin without duplicating UI progress.
