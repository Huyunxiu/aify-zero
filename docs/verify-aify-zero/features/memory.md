# Memory

Memory keeps Markdown notes in three host-side scopes: `operator`, `bot`, and `project`.
A Main Session gets a frozen Memory Snapshot at the prompt tail. Dreaming can update notes
across scopes, but it cannot change `PINNED.md`.

## Sub-features

- `/settings/memory` shows the Memory switches, the Memory model, `Export Markdown`, and
  `Dream Now`.
- The scope selector is a Segmented Control with `Operator`, `Bot`, and `Project`. The Bot
  and Project options show a target picker when one or more targets exist.
- Notes can be listed, opened, created, edited, saved, deleted, and moved between scopes.
  Create refuses an existing path with `409 MEMORY_FILE_EXISTS` and keeps the old body.
- A Main Session can call `memory-list`, `memory-read`, `memory-write`, `memory-edit`, and
  `memory-delete`. Read-only sessions get the read tools only.
- `search-transcripts` and `read-transcript` recall settled turns from earlier Main
  Sessions. Project-scoped search stays on the attached Project.
- The Context Window panel shows a `Memory` category with per-scope tokens.
- `Dream Now` runs manual Dreaming. The run appears under the Dreaming History view.
- The Memory Snapshot is frozen for the session. A later memory write does not change it;
  the 60 minute idle TTL or a changed upstream prefix digest does.

## How to get to it (user POV)

Open `Settings` at the bottom left and choose `Memory`. The same page is at
`/settings/memory`. The Project menu, a Bot settings link, and the Context Window's
`Memory` category also open this page.

Choose a scope, enter a new note path, and select `Create`. Edit the body and select
`Save`. The `Open`, `Move`, and Delete controls act on the selected note. `Dream Now`
starts a Dreaming pass for the selected scope. `Export Markdown` downloads the combined
notes.

For a running session, send a message that needs Memory. Open `Context window usage` to
see the Memory category and its token share.

## Driving it with the guide helper

The helper starts one isolated stack with the `memory` scene. It drives the real API and
the real `/settings/memory` page, then stops the stack and keeps the evidence.

```bash
PLAYWRIGHT_BROWSERS_PATH=.e2e/browsers \
LD_LIBRARY_PATH=.e2e/sysroot/usr/lib/x86_64-linux-gnu \
vp exec tsx docs/verify-aify-zero/scripts/memory.ts
```

The scene is `docs/verify-aify-zero/scenes/memory.json`. The helper creates a primary
Project, a foreign Project, a second Bot, and notes in all three scopes. A sibling Bot
records `project-orchid-815` in the primary Project, and a foreign Project records
`foreign-cedar-999`. A Main Session attached to the primary Project runs two
`search-transcripts` calls with `scope: "project"`. Its recorded results must include the
sibling Bot's session and must exclude the foreign Project.

The helper also seeds a session with `marigold-742`, writes the operator index, and sends
a Main Session message. It asserts that the tool results for `memory-list`, `memory-read`,
`memory-write`, `memory-edit`, `memory-delete`, `search-transcripts`, and
`read-transcript` all have code `ok`, that `memory-delete` removes the seed note, and that
the seeded phrase comes back from recall. It creates a read-only Side Session and checks
that its recorded tool list has the Memory read and recall tools but no write, edit, or
delete tool.

It reads the Context Breakdown and asserts that the Memory token count stays the same
after an operator file write. It changes the Approval Policy and asserts that the Memory
token count changes, proving the prefix digest refresh. It then resets `MEMORY.md`, moves
the stored snapshot timestamps back 61 minutes, and runs another turn. The changed Memory
token count and new frozen timestamp prove the 60 minute idle TTL refresh without a
61 minute wait.

In Settings it switches between both Bot targets and both Project targets, then opens
`LIVE.md` and moves it to the primary Project with the Settings controls. It asserts that
the UI Move causes no failed Memory request and that the API export includes the moved
note. It clicks `Export Markdown` and saves the download, then clicks `Dream Now` and
asserts that the manual run is `done` and wrote `DREAM.md`. It opens the `Dreaming History`
view and checks the manual run badge.

It creates a disposable operator note, opens it, and deletes it with the Settings Delete
control. It asserts that no Memory request fails and no `Request failed` toast appears
after the successful delete. Finally, it creates an idle Main Session, moves that
session's `updated_at` timestamp back 16 minutes, and waits for the real two-minute
Dreaming scanner. The recorded run must have trigger `idle`, status `done`, and the
content `IDLE.md`.

The helper writes its proof under
`.e2e/verify/evidence/<stamp>-memory/`. It keeps the scene log and data directory.

There is no `drive.ts --feature memory` case yet. Use this helper for the complete
Memory pass.

## Gotchas

- Delete and Move remove the leaving path from the cached file list before the list
  refreshes. Do not invalidate the old `memory-file` query at the same time. That request
  races the successful mutation and makes the global query error handler show a false 404
  toast for a removed path.
- `Dream Now` uses the next streaming rule in the scene. Do not add unrelated chat
  requests before the helper reaches it.
- A session uses the snapshot that was frozen when it started. To test a refresh, change
  the Approval Policy or expire the stored idle timestamps past 60 minutes; a note write
  alone must not change the active session's Memory bytes.
- The idle Dreaming check backdates `session.updated_at` past the 15 minute threshold and
  waits for the next real scheduler scan. Do not replace this with a direct
  `memory.dream` call; that call proves manual Dreaming only. The pre-compaction trigger
  still needs a live compaction or server test, and this helper does not start one.
- Duplicate-create `409 MEMORY_FILE_EXISTS` is covered by the API and store tests. The
  helper does not enter an existing path in the Settings Create form.
