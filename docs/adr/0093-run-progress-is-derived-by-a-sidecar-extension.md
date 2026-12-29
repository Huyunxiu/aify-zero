# Run Progress is derived by a sidecar extension

Asking the main model to maintain a manual checklist tool creates two persistent failure modes:
the model forgets to tick items during heavy work, and bouncing the model after its final reply
to fix stale boxes wastes an expensive step and duplicates text on screen. Instead, **Run
Progress** is derived by a built-in sidecar **Extension** (parallel to `TitleExtension`), and
the kernel ships no manual checklist tool in this phase.

## Rules

- **Skip short runs**: the sidecar does not invoke a model for short turns (fewer than 4 steps).
- **Throttled skeleton input**: on longer runs, the sidecar updates on new step or tool activity
  using adaptive backoff (every 4 steps or 15 seconds through step 20, every 8 steps or 30 seconds
  through step 60, and every 20 steps or 60 seconds after step 60, with a 10-second minimum model
  cooldown) and settles once when the turn ends. It reads only the prior progress snapshot, the
  user goal, and compact tool-action skeletons, never full conversation text or raw tool outputs.
- **Zero-token fallback**: the extension reuses the configured **Memory Model**
  (`settings.memoryModel`) as its optional lightweight sidecar model. When unset, when no client
  subscribes to the session stream, or when the sidecar call fails, the extension falls back to
  deterministic local rule extraction from tool names and targets.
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
