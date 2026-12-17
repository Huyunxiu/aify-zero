# Memory

Memory keeps Markdown notes in three host-side scopes: `operator`, `bot`, and `project`.
A Main Session gets a frozen Memory Snapshot at the prompt tail. Dreaming can update notes
across scopes, but it cannot change `PINNED.md`.

## Sub-features

- `/settings/memory` shows the Memory switches, the Memory model, `Export Markdown`, and
  `Dream Now`.
- The scope selector shows `Operator`, `Bot`, and `Project` tabs. The Bot and Project tabs
  show a target picker when one or more targets exist.
- Notes can be listed, opened, created, edited, saved, deleted, and moved between scopes.
  Create refuses an existing path with `409 MEMORY_FILE_EXISTS` and keeps the old body.
- A Main Session can call `memory-list`, `memory-read`, `memory-write`, `memory-edit`, and
  `memory-delete`. Read-only sessions get the read tools only.
- `search-transcripts` and `read-transcript` recall settled turns from earlier Main
  Sessions. Project-scoped search stays on the attached Project.
- The Context Window panel shows a `Memory` category with per-scope tokens.
- `Dream Now` runs manual Dreaming. The run appears under the Dreaming History tab.
- The Memory Snapshot is frozen for the session. A later memory write does not change it;
  the 60 minute idle TTL or a changed upstream prefix digest does.

## How to get to it (user POV)

Open `Settings` at the bottom left and choose `Memory`. The same page is at
`/settings/memory`. The Project menu, a Bot settings link, and the Context Window's
`Memory` category also open this page.

Choose a scope tab, enter a new note path, and select `Create`. Edit the body and select
`Save`. The `Open`, `Move`, and Delete controls act on the selected note. `Dream Now`
starts a Dreaming pass for the selected scope. `Export Markdown` downloads the combined
notes.

For a running session, send a message that needs Memory. Open `Context window usage` to
see the Memory category and its token share.

## Driving it with the guide helper

The helper starts one isolated stack with the `memory` scene. It drives the real API and
the real `/settings/memory` page, then stops the stack and keeps the evidence.

```bash
vp exec tsx docs/verify-aify-zero/scripts/memory.ts
```

The scene is `docs/verify-aify-zero/scenes/memory.json`. The helper seeds a source
session with `marigold-742`, writes the operator index, and sends a Main Session message.
It asserts that the tool results for `memory-list`, `memory-read`, `memory-write`,
`memory-edit`, `memory-delete`, `search-transcripts`, and `read-transcript` all have code
`ok`, that `memory-delete` removes the seed note, and that the seeded phrase comes back
from recall. It also creates a read-only Side Session and checks that its recorded tool
list has the Memory read and recall tools but no write, edit, or delete tool.

It then reads the Context Breakdown and asserts that the Memory token count stays the
same after an operator file write. It changes the Approval Policy and asserts that the
Memory token count changes, proving the prefix digest refresh. It moves `LIVE.md` to the
new Project and reads it there. It clicks `Export Markdown` and saves the download, then
clicks `Dream Now` and asserts that the manual run is `done` and wrote `DREAM.md`. It
opens the `Dreaming History` tab and checks the manual run badge.

The helper writes its proof under
`.e2e/verify/evidence/<stamp>-memory/`. It keeps the scene log and data directory.

There is no `drive.ts --feature memory` case yet. Use this helper for the complete
Memory pass.

## Gotchas

- Deleting the selected note can show a false 404 toast after the delete succeeds. The
  list recovers and the file is gone. This is a recorded minor UX bug, not a delete
  failure.
- The delete toast comes from the active note query asking for the removed path. Check
  the API result and the file list, not only the toast.
- `Dream Now` uses the next streaming rule in the scene. Do not add unrelated chat
  requests before the helper reaches it.
- A session uses the snapshot that was frozen when it started. To test a refresh, change
  the Approval Policy or wait for the 60 minute idle TTL; a note write alone must not
  change the active session's Memory bytes.
- This helper does not wait for idle or pre-compaction Dreaming. Those timer paths need a
  15 minute idle wait or a live compaction; the server tests cover their queue logic.
