# An artifact revision is an immutable snapshot

An Assistant presents deliverables — images, videos, documents, or interactive HTML (Generative
UI) — explicitly through the `present-artifact` tool instead of burying file paths in prose or
scanning the workspace automatically. Each `Artifact` carries a stable session-scoped `key`.
Presenting again with the same `key` appends the next `Artifact Revision` (`v1`, `v2`, ...); a new
`key` creates a new `Artifact`. Mid-task previews use the same `Artifact` model, ordered newest
first in the `Artifacts View` with manual archive to hide superseded work.

Each `Artifact Revision` holds either one file or a bounded multi-file bundle (up to 200 files,
skipping `.git` and `node_modules`). Bytes are streamed for SHA-256 hashing and stored as immutable
content-addressed objects under `<sessionDir>/artifacts/objects/<sha256>`, preferring copy-on-write
cloning (`COPYFILE_FICLONE`) on supporting filesystems so large media files avoid double disk usage
and full-buffer reads. Files or revisions above hard limits (1 GiB per file, 2 GiB per revision) are
refused explicitly instead of degrading to unversioned workspace pointers. Optional `sourcePath`
records let the Operator restore any revision back to the workspace.

Subagents may call `present-artifact` into their own child session (visible in `Subagent View`).
Their `Completion Notice` automatically includes a structured artifact summary list so handoff never
relies on the final text snippet alone; the main Assistant can adopt chosen subagent artifacts
zero-copy by referencing the object owner session. A `Fork` copies pre-fork artifact metadata with
zero-copy owner references and diverges independently afterward. Ownership remains on the session,
while a Bot portfolio aggregates across all sessions owned by that Bot.

## Considered Options

- **Workspace path pointers**: avoids copying bytes, but workspace overwrites or deletes destroy
  previous versions (`v1`, `v2`).
- **Automatic workspace file scanning**: captures temporary scripts and test screenshots as noise
  and guesses which files form a bundle.
- **Separate "temporary preview" and "final artifact" concepts**: doubles UI surfaces and forces
  the model to guess whether the Operator will pivot later.
- **Direct subagent writes into the parent panel or prose-only handoff**: clutters the parent
  workbench during parallel work or drops paths when the final step is a short confirmation.
- **Silent degradation of large files to unversioned pointers**: breaks the invariant that every
  `Artifact Revision` is durable and restorable.

## Consequences

- Every `Artifact Revision` survives workspace edits and deletes and can be restored on demand.
- Copy-on-write cloning, subagent adoption, and fork inheritance reuse objects without duplicating
  bytes on disk.
- Manual deletion of a revision or artifact immediately unlinks unreferenced digest objects to
  reclaim space without a background garbage collector.
